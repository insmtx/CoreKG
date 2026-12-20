import {
  AppError,
  configSecretError,
  createId,
  withTransaction,
  writeAuditLog,
  type Db,
} from "@corekg/framework";
import type { CatalogServicePort } from "@corekg/catalog";
import { QUERY_SOURCE_KINDS, type QuerySourceKind } from "../domain/query.js";
import type { QueryRepository, QuerySource, QuerySourceKey, Trx } from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const SOURCE_NOT_FOUND = (): AppError =>
  new AppError("query_source_not_found", 404, "query_source_not_found");
const SOURCE_DISABLED = (): AppError =>
  new AppError("query_source_disabled", 409, "query_source_disabled");

/** Built-in sources every namespace gets without an explicit registration. */
const INTERNAL_SOURCES = [
  {
    sourceKind: "internal_knowledge" as QuerySourceKind,
    ownerModule: "retrieval",
    ownerKey: "builtin",
    displayName: "Knowledge base",
  },
  {
    sourceKind: "internal_memory" as QuerySourceKind,
    ownerModule: "memory",
    ownerKey: "builtin",
    displayName: "Agent memory",
  },
];

export interface RegisterQuerySourceInput {
  orgId: number;
  namespaceId: number;
  actorId: number;
  sourceKind: string;
  ownerModule: string;
  ownerKey: string;
  displayName: string;
  capabilities?: Record<string, unknown>;
}

export interface QuerySourceServiceDeps {
  db: Db;
  repository: QueryRepository;
  /** Optional; catalog asset registration/archiving is skipped when absent. */
  catalog?: CatalogServicePort;
  now?: () => Date;
}

export class QuerySourceService {
  private readonly repository: QueryRepository;
  private readonly clock: () => Date;

  constructor(private readonly deps: QuerySourceServiceDeps) {
    this.repository = deps.repository;
    this.clock = deps.now ?? (() => new Date());
  }

  /** Idempotent on the active unique key; audits every call, catalog asset only on creation. */
  async register(input: RegisterQuerySourceInput): Promise<QuerySource> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    const actorId = nonNegativeInt(input.actorId, "actorId");
    const sourceKind = kindOf(input.sourceKind);
    const ownerModule = bounded(input.ownerModule, 64, "owner_module");
    const ownerKey = bounded(input.ownerKey, 128, "owner_key");
    const displayName = bounded(input.displayName, 255, "display_name");
    const capabilities = capabilitiesOf(input.capabilities);
    const key: QuerySourceKey = { orgId, namespaceId, sourceKind, ownerModule, ownerKey };

    const registerInTx = async (trx: Trx): Promise<{ source: QuerySource; created: boolean }> => {
      const existing = await this.repository.findActiveByKey(trx, key);
      if (existing !== null) {
        const updated = await this.repository.updateActive(trx, existing.id, {
          displayName,
          capabilities,
          now: this.clock(),
        });
        await this.auditRegistered(trx, updated, actorId);
        return { source: updated, created: false };
      }
      const inserted = await this.repository.insert(trx, {
        publicId: createId(),
        ...key,
        displayName,
        capabilities,
        createdBy: actorId,
      });
      await this.auditRegistered(trx, inserted, actorId);
      return { source: inserted, created: true };
    };

    let result: { source: QuerySource; created: boolean };
    try {
      result = await withTransaction(this.deps.db, registerInTx);
    } catch (error) {
      // Concurrent registration won the unique index; the loser updates that row.
      if (!isUniqueViolation(error)) throw error;
      result = await withTransaction(this.deps.db, registerInTx);
    }
    if (result.created) {
      await this.registerCatalogAsset(result.source, actorId);
    }
    return result.source;
  }

  async list(orgId: number, namespaceId: number): Promise<QuerySource[]> {
    const scope = {
      orgId: positiveInt(orgId, "orgId"),
      namespaceId: nonNegativeInt(namespaceId, "namespaceId"),
    };
    return this.repository.list(this.deps.db, scope);
  }

  async archive(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
    actorId: number;
  }): Promise<void> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    const actorId = nonNegativeInt(input.actorId, "actorId");
    if (typeof input.publicId !== "string" || input.publicId.length === 0) {
      throw INVALID("publicId is required");
    }
    const archived = await withTransaction(this.deps.db, async (trx): Promise<QuerySource | null> => {
      const row = await this.repository.findByPublicId(trx, {
        orgId,
        namespaceId,
        publicId: input.publicId,
      });
      if (row === null) throw SOURCE_NOT_FOUND();
      if (row.status === "archived") return null;
      await this.repository.setStatus(trx, row.id, "archived");
      await writeAuditLog(trx, {
        orgId,
        namespaceId,
        actorId,
        action: "query.source.archived",
        resourceType: "query_source",
        resourceId: row.id,
        before: { public_id: row.publicId, status: row.status },
        after: { public_id: row.publicId, status: "archived" },
      });
      return row;
    });
    if (archived === null || this.deps.catalog === undefined) return;
    // The catalog port cannot look assets up by owner key until Task 4's
    // findAssetByKey; registerAsset is idempotent, so it resolves the active
    // asset (re-creating one that was archived directly in the catalog is
    // harmless churn). shortcut: replace with findAssetByKey in Task 4.
    const asset = await this.deps.catalog.registerAsset(this.catalogAssetInput(archived, actorId));
    await this.deps.catalog.archiveAsset({ orgId, assetPublicId: asset.publicId });
  }

  /** Insert-if-absent for the two built-ins; no audit or catalog call on existing rows. */
  async ensureInternalSources(orgId: number, namespaceId: number, actorId = 0): Promise<void> {
    const org = positiveInt(orgId, "orgId");
    const ns = nonNegativeInt(namespaceId, "namespaceId");
    const actor = nonNegativeInt(actorId, "actorId");
    for (const builtin of INTERNAL_SOURCES) {
      const key: QuerySourceKey = { ...builtin, orgId: org, namespaceId: ns };
      let created: QuerySource | null = null;
      try {
        created = await withTransaction(this.deps.db, async (trx): Promise<QuerySource | null> => {
          const existing = await this.repository.findActiveByKey(trx, key);
          if (existing !== null) return null;
          const row = await this.repository.insert(trx, {
            publicId: createId(),
            ...key,
            displayName: builtin.displayName,
            capabilities: {},
            createdBy: actor,
          });
          await this.auditRegistered(trx, row, actor);
          return row;
        });
      } catch (error) {
        if (isUniqueViolation(error)) continue; // a concurrent ensure inserted it first
        throw error;
      }
      if (created !== null) {
        await this.registerCatalogAsset(created, actor);
      }
    }
  }

  /** Execution gate: namespace-scoped, archived/missing -> 404, disabled -> 409. */
  async getForExecution(
    orgId: number,
    namespaceId: number,
    sourcePublicId: string,
  ): Promise<QuerySource> {
    const row = await this.repository.findByPublicId(this.deps.db, {
      orgId: positiveInt(orgId, "orgId"),
      namespaceId: nonNegativeInt(namespaceId, "namespaceId"),
      publicId: sourcePublicId,
    });
    if (row === null || row.status === "archived") throw SOURCE_NOT_FOUND();
    if (row.status === "disabled") throw SOURCE_DISABLED();
    return row;
  }

  private async registerCatalogAsset(source: QuerySource, actorId: number): Promise<void> {
    await this.deps.catalog?.registerAsset(this.catalogAssetInput(source, actorId));
  }

  private catalogAssetInput(
    source: QuerySource,
    actorId: number,
  ): Parameters<CatalogServicePort["registerAsset"]>[0] {
    return {
      orgId: source.orgId,
      namespaceId: source.namespaceId,
      assetType: "query_source",
      ownerModule: "query",
      ownerKey: source.publicId,
      displayName: source.displayName,
      retentionClass: "query_record",
      sensitivity: "internal",
      createdBy: actorId,
    };
  }

  /** Metadata only — capability values must never reach the audit trail (R5). */
  private auditRegistered(trx: Trx, row: QuerySource, actorId: number): Promise<void> {
    return writeAuditLog(trx, {
      orgId: row.orgId,
      namespaceId: row.namespaceId,
      actorId,
      action: "query.source.registered",
      resourceType: "query_source",
      resourceId: row.id,
      after: {
        public_id: row.publicId,
        source_kind: row.sourceKind,
        owner_module: row.ownerModule,
        owner_key: row.ownerKey,
        display_name: row.displayName,
        status: row.status,
      },
    });
  }
}

function kindOf(value: string): QuerySourceKind {
  if (!(QUERY_SOURCE_KINDS as readonly string[]).includes(value)) {
    throw INVALID(`unknown source_kind: ${value}`);
  }
  return value as QuerySourceKind;
}

function capabilitiesOf(value: Record<string, unknown> | undefined): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw INVALID("capabilities must be a plain object");
  }
  const error = configSecretError(value);
  if (error !== undefined) {
    throw new AppError("invalid_capabilities", 400, error);
  }
  return value;
}

function bounded(value: string, max: number, field: string): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max) {
    throw INVALID(`${field} must be 1..${max} characters`);
  }
  return value;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "23505"
  );
}

function positiveInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0) throw INVALID(`${field} must be a positive integer`);
  return value;
}

function nonNegativeInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) throw INVALID(`${field} must be a non-negative integer`);
  return value;
}
