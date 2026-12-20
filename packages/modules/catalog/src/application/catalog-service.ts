import {
  AppError,
  createId,
  getRequestContext,
  PostgresOutboxWriter,
  withTransaction,
  writeAuditLog,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventType, EventEnvelope } from "@corekg/contracts";
import type { SensitivityLevel } from "@corekg/permission";
import { SENSITIVITY_LEVELS } from "@corekg/permission";
import {
  isCatalogAssetType,
  isDataClass,
  isLineageRelation,
  isRetentionDeleteMode,
  PLATFORM_RETENTION_DEFAULTS,
  type CatalogAsset,
  type DataClass,
  type LineageGraph,
  type LineageGraphEdge,
  type LineageRelation,
  type RetentionPolicyValue,
} from "../domain/catalog.js";
import type {
  CatalogAssetInput,
  CatalogRepository,
  CatalogServicePort,
  FindAssetByKeyInput,
  GetAssetInput,
  LineageEdgeInput,
  ListAssetsInput,
  SetRetentionOverrideInput,
  Trx,
} from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const NOT_FOUND = (): AppError =>
  new AppError("catalog_asset_not_found", 404, "catalog_asset_not_found");

export interface CatalogServiceDeps {
  db: Db;
  repository: CatalogRepository;
  outbox?: OutboxWriter;
  now?: () => Date;
}

export class CatalogService implements CatalogServicePort {
  private readonly repository: CatalogRepository;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: CatalogServiceDeps) {
    this.repository = deps.repository;
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async registerAsset(input: CatalogAssetInput): Promise<CatalogAsset> {
    const key = {
      orgId: positiveInt(input.orgId, "orgId"),
      namespaceId: nonNegativeInt(input.namespaceId, "namespaceId"),
      assetType: input.assetType,
      ownerModule: input.ownerModule,
      ownerKey: input.ownerKey,
    };
    if (!isCatalogAssetType(key.assetType)) {
      throw INVALID(`unknown asset_type: ${key.assetType}`);
    }
    if (!nonEmpty(key.ownerModule) || !nonEmpty(key.ownerKey)) {
      throw INVALID("owner_module and owner_key are required");
    }
    const sensitivity = input.sensitivity ?? "internal";
    if (!isSensitivityLevel(sensitivity)) {
      throw INVALID(`unknown sensitivity: ${sensitivity}`);
    }
    const retentionClass = input.retentionClass ?? "generic_file";
    if (!isDataClass(retentionClass)) {
      throw INVALID(`unknown retention_class: ${retentionClass}`);
    }

    return withTransaction(this.deps.db, async (trx) => {
      const existing = await this.repository.findActiveByKey(trx, key);
      if (existing !== null) return existing;
      const asset = await this.repository.insertAsset(trx, {
        publicId: createId(),
        orgId: key.orgId,
        namespaceId: key.namespaceId,
        assetType: key.assetType,
        ownerModule: key.ownerModule,
        ownerKey: key.ownerKey,
        displayName: input.displayName,
        description: input.description ?? null,
        sensitivity,
        retentionClass,
        metadata: input.metadata ?? {},
        createdBy: input.createdBy ?? 0,
      });
      await writeAuditLog(trx, {
        orgId: asset.orgId,
        namespaceId: asset.namespaceId,
        actorId: asset.createdBy,
        action: "catalog.asset.registered",
        resourceType: "catalog_asset",
        resourceId: asset.id,
        after: {
          public_id: asset.publicId,
          asset_type: asset.assetType,
          owner_module: asset.ownerModule,
          owner_key: asset.ownerKey,
          sensitivity: asset.sensitivity,
          retention_class: asset.retentionClass,
        },
      });
      await this.append(trx, "catalog.asset.registered", {
        aggregateType: "catalog_asset",
        aggregateId: asset.id,
        aggregateVersion: 1,
        orgId: asset.orgId,
        namespaceId: asset.namespaceId,
        payload: {
          asset_public_id: asset.publicId,
          asset_type: asset.assetType,
          owner_module: asset.ownerModule,
          owner_key: asset.ownerKey,
          retention_class: asset.retentionClass,
        },
      });
      return asset;
    }).catch(async (error: unknown) => {
      // Concurrent registration won the unique index; the loser returns its row.
      if (isUniqueViolation(error)) {
        const raced = await this.repository.findActiveByKey(this.deps.db, key);
        if (raced !== null) return raced;
      }
      throw error;
    });
  }

  async archiveAsset(input: { orgId: number; assetPublicId: string }): Promise<void> {
    const orgId = positiveInt(input.orgId, "orgId");
    await withTransaction(this.deps.db, async (trx) => {
      const asset = await this.repository.findByPublicId(trx, orgId, input.assetPublicId);
      if (asset === null) throw NOT_FOUND();
      if (asset.status !== "active") return;
      await this.repository.setStatus(trx, asset.id, "archived");
      await writeAuditLog(trx, {
        orgId: asset.orgId,
        namespaceId: asset.namespaceId,
        action: "catalog.asset.archived",
        resourceType: "catalog_asset",
        resourceId: asset.id,
        before: { public_id: asset.publicId, status: asset.status },
        after: { public_id: asset.publicId, status: "archived" },
      });
      await this.append(trx, "catalog.asset.archived", {
        aggregateType: "catalog_asset",
        aggregateId: asset.id,
        aggregateVersion: 2,
        orgId: asset.orgId,
        namespaceId: asset.namespaceId,
        payload: { asset_public_id: asset.publicId },
      });
    });
  }

  async findAssetByKey(input: FindAssetByKeyInput): Promise<CatalogAsset | null> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    if (!nonEmpty(input.ownerModule) || !nonEmpty(input.ownerKey)) {
      throw INVALID("owner_module and owner_key are required");
    }
    if (input.assetType !== undefined && !isCatalogAssetType(input.assetType)) {
      throw INVALID(`unknown asset_type: ${String(input.assetType)}`);
    }
    return this.repository.findActiveByOwner(this.deps.db, { ...input, orgId, namespaceId });
  }

  async recordLineage(input: LineageEdgeInput): Promise<void> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    if (!isLineageRelation(input.relation)) {
      throw INVALID(`unknown lineage relation: ${input.relation}`);
    }
    if (input.fromAssetId === input.toAssetId) {
      throw INVALID("lineage edges must connect two distinct assets");
    }
    await withTransaction(this.deps.db, async (trx) => {
      const assets = await this.repository.findByIds(trx, orgId, [
        input.fromAssetId,
        input.toAssetId,
      ]);
      if (assets.length !== 2) throw INVALID("lineage_asset_not_found");
      await this.repository.insertLineageEdge(trx, {
        publicId: createId(),
        orgId,
        namespaceId,
        fromAssetId: input.fromAssetId,
        toAssetId: input.toAssetId,
        relation: input.relation as LineageRelation,
        detail: input.detail ?? {},
        actorType: input.actorType ?? null,
        actorId: input.actorId ?? null,
      });
      await writeAuditLog(trx, {
        orgId,
        namespaceId,
        actorId: input.actorId ?? null,
        action: "catalog.lineage.recorded",
        resourceType: "catalog_lineage_edge",
        after: {
          relation: input.relation,
          from: assets.find((a) => a.id === input.fromAssetId)?.publicId,
          to: assets.find((a) => a.id === input.toAssetId)?.publicId,
        },
      });
    });
  }

  /**
   * Unscoped org-wide traversal for internal callers (retention cleanup,
   * cross-module lineage views). HTTP reads must use `traceLineageScoped`:
   * this method can surface metadata of assets the caller may not read.
   */
  async traceLineage(input: {
    orgId: number;
    assetPublicId: string;
    depth?: number;
  }): Promise<LineageGraph> {
    const orgId = positiveInt(input.orgId, "orgId");
    const root = await this.repository.findByPublicId(this.deps.db, orgId, input.assetPublicId);
    if (root === null) throw NOT_FOUND();
    return this.walkLineage(orgId, root, input.depth, () => true);
  }

  /**
   * Lineage gated per node: the root and every returned node/edge must pass
   * the caller's namespace-scoped sensitivity levels (SensitivityGate
   * readScope pushed down). Invisible nodes also stop BFS expansion, so
   * confidential/restricted assets cannot leak org-wide through neighbours.
   */
  async traceLineageScoped(input: {
    orgId: number;
    assetPublicId: string;
    depth?: number;
    /** namespaceId -> readable sensitivity levels; missing key = namespace unreadable. */
    scopeByNamespace: ReadonlyMap<number, readonly SensitivityLevel[]>;
  }): Promise<LineageGraph> {
    const orgId = positiveInt(input.orgId, "orgId");
    const visible = (asset: CatalogAsset): boolean =>
      input.scopeByNamespace.get(asset.namespaceId)?.includes(asset.sensitivity) ?? false;
    const root = await this.repository.findByPublicId(this.deps.db, orgId, input.assetPublicId);
    if (root === null || !visible(root)) throw NOT_FOUND();
    return this.walkLineage(orgId, root, input.depth, visible);
  }

  private async walkLineage(
    orgId: number,
    root: CatalogAsset,
    depthInput: number | undefined,
    visible: (asset: CatalogAsset) => boolean,
  ): Promise<LineageGraph> {
    const depth = Math.min(Math.max(depthInput ?? 3, 1), 5);
    const assets = new Map<number, CatalogAsset>([[root.id, root]]);
    const visited = new Set<number>([root.id]);
    const rawEdges: Array<{ from: number; to: number; relation: LineageRelation; detail: Record<string, unknown> }> = [];
    const seenEdges = new Set<string>();
    let frontier = [root.id];
    for (let hop = 0; hop < depth && frontier.length > 0; hop += 1) {
      const found = await this.repository.findLineageEdges(this.deps.db, orgId, frontier);
      const next: number[] = [];
      for (const edge of found) {
        const key = `${edge.fromAssetId}->${edge.toAssetId}:${edge.relation}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        rawEdges.push({
          from: edge.fromAssetId,
          to: edge.toAssetId,
          relation: edge.relation,
          detail: edge.detail,
        });
        for (const id of [edge.fromAssetId, edge.toAssetId]) {
          if (!visited.has(id)) {
            visited.add(id);
            next.push(id);
          }
        }
      }
      for (const asset of await this.repository.findByIds(this.deps.db, orgId, next)) {
        if (visible(asset)) assets.set(asset.id, asset);
      }
      frontier = next.filter((id) => assets.has(id));
    }
    const edges: LineageGraphEdge[] = [];
    for (const edge of rawEdges) {
      const from = assets.get(edge.from);
      const to = assets.get(edge.to);
      if (from === undefined || to === undefined) continue;
      edges.push({
        fromAssetPublicId: from.publicId,
        toAssetPublicId: to.publicId,
        relation: edge.relation,
        detail: edge.detail,
      });
    }
    return {
      rootPublicId: root.publicId,
      nodes: [...assets.values()].map((asset) => ({
        publicId: asset.publicId,
        assetType: asset.assetType,
        displayName: asset.displayName,
        sensitivity: asset.sensitivity,
        status: asset.status,
      })),
      edges,
    };
  }

  async resolveRetention(input: {
    orgId: number;
    namespaceId: number;
    dataClass: DataClass;
  }): Promise<RetentionPolicyValue> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    if (!isDataClass(input.dataClass)) {
      throw INVALID(`unknown data_class: ${input.dataClass}`);
    }
    if (namespaceId > 0) {
      const ns = await this.repository.findActivePolicy(this.deps.db, orgId, namespaceId, input.dataClass);
      if (ns !== null) {
        return {
          dataClass: ns.dataClass,
          retainDays: ns.retainDays,
          deleteMode: ns.deleteMode,
          source: "namespace",
        };
      }
    }
    const org = await this.repository.findActivePolicy(this.deps.db, orgId, 0, input.dataClass);
    if (org !== null) {
      return {
        dataClass: org.dataClass,
        retainDays: org.retainDays,
        deleteMode: org.deleteMode,
        source: "organization",
      };
    }
    const platform = PLATFORM_RETENTION_DEFAULTS[input.dataClass];
    return { dataClass: input.dataClass, ...platform, source: "platform" };
  }

  async setRetentionOverride(input: SetRetentionOverrideInput): Promise<RetentionPolicyValue> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    if (!isDataClass(input.dataClass)) {
      throw INVALID(`unknown data_class: ${input.dataClass}`);
    }
    if (!isRetentionDeleteMode(input.deleteMode)) {
      throw INVALID(`unknown delete_mode: ${input.deleteMode}`);
    }
    if (!Number.isInteger(input.retainDays) || input.retainDays <= 0) {
      throw INVALID("retain_days must be a positive integer");
    }
    const record = await withTransaction(this.deps.db, async (trx) => {
      const current = await this.repository.findActivePolicy(
        trx,
        orgId,
        namespaceId,
        input.dataClass,
      );
      if (current !== null) await this.repository.archivePolicy(trx, current.id);
      const created = await this.repository.insertPolicy(trx, {
        publicId: createId(),
        orgId,
        namespaceId,
        dataClass: input.dataClass,
        retainDays: input.retainDays,
        deleteMode: input.deleteMode,
        version: (current?.version ?? 0) + 1,
        createdBy: input.actorId,
      });
      await writeAuditLog(trx, {
        orgId,
        namespaceId,
        actorId: input.actorId,
        action: "catalog.retention.override",
        resourceType: "retention_policy",
        resourceId: created.id,
        before:
          current === null
            ? null
            : { retain_days: current.retainDays, delete_mode: current.deleteMode, version: current.version },
        after: { retain_days: created.retainDays, delete_mode: created.deleteMode, version: created.version },
      });
      await this.append(trx, "catalog.retention.changed", {
        aggregateType: "retention_policy",
        aggregateId: created.id,
        aggregateVersion: created.version,
        orgId,
        namespaceId,
        payload: {
          data_class: created.dataClass,
          version: created.version,
          retain_days: created.retainDays,
          delete_mode: created.deleteMode,
          namespace_id: String(created.namespaceId),
        },
      });
      return created;
    });
    return {
      dataClass: record.dataClass,
      retainDays: record.retainDays,
      deleteMode: record.deleteMode,
      source: namespaceId === 0 ? "organization" : "namespace",
    };
  }

  async listAssets(input: ListAssetsInput): Promise<CatalogAsset[]> {
    const orgId = positiveInt(input.orgId, "orgId");
    if (input.sensitivityLevels.some((level) => !isSensitivityLevel(level))) {
      throw INVALID("unknown sensitivity level in filter");
    }
    if (!Number.isInteger(input.limit) || input.limit <= 0 || input.offset < 0) {
      throw INVALID("limit must be positive and offset non-negative");
    }
    return this.repository.listActive(this.deps.db, {
      ...input,
      orgId,
      namespaceIds: input.namespaceIds.map((id) => nonNegativeInt(id, "namespaceId")),
    });
  }

  async getAsset(input: GetAssetInput): Promise<CatalogAsset> {
    const orgId = positiveInt(input.orgId, "orgId");
    const asset = await this.repository.findByPublicId(this.deps.db, orgId, input.assetPublicId);
    if (asset === null || asset.status !== "active") throw NOT_FOUND();
    if (!input.namespaceIds.includes(asset.namespaceId)) throw NOT_FOUND();
    return asset;
  }

  private async append(
    trx: Trx,
    eventType: EventType,
    fields: {
      aggregateType: string;
      aggregateId: number;
      aggregateVersion: number;
      orgId: number;
      namespaceId: number;
      payload: Record<string, unknown>;
    },
  ): Promise<void> {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: fields.aggregateType,
      aggregate_id: String(fields.aggregateId),
      aggregate_version: fields.aggregateVersion,
      org_id: String(fields.orgId),
      namespace_id: String(fields.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: fields.payload,
    };
    await this.outbox.append(trx, event);
  }
}

function isSensitivityLevel(value: string): value is SensitivityLevel {
  return (SENSITIVITY_LEVELS as readonly string[]).includes(value);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "23505"
  );
}

function nonEmpty(value: string): boolean {
  return typeof value === "string" && value.length > 0;
}

function positiveInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0) throw INVALID(`${field} must be a positive integer`);
  return value;
}

function nonNegativeInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) throw INVALID(`${field} must be a non-negative integer`);
  return value;
}
