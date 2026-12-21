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
import type { EventEnvelope } from "@corekg/contracts";
import {
  MAX_RECORD_BYTES,
  PLUGIN_COLLECTION_NAME_RE,
  validateIndexedFields,
  type PluginCollection,
  type PluginRecord,
} from "../domain/plugin-storage.js";
import {
  assertPluginPrincipal,
  positiveSafeInt,
  type PluginQuotaService,
} from "./plugin-quota-service.js";
import type {
  PluginCollectionRepository,
  PluginStoragePrincipal,
  ResolvedCondition,
  Trx,
} from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const COLLECTION_MISSING = (): AppError =>
  new AppError("plugin_collection_not_found", 404, "plugin_collection_not_found");
const RECORD_MISSING = (): AppError =>
  new AppError("plugin_record_not_found", 404, "plugin_record_not_found");
const UNDECLARED = (field: string): AppError =>
  new AppError("undeclared_field", 400, `undeclared_field:${field.slice(0, 80)}`);
const QUOTA_413 = (): AppError =>
  new AppError("plugin_quota_exceeded", 413, "plugin_quota_exceeded");

export interface CreateCollectionInput {
  name: string;
  indexed_fields: string[];
  quota_records?: number;
  quota_bytes?: number;
}

export interface PluginRecordQueryCondition {
  field: string;
  op: "eq" | "gte" | "lte";
  value: unknown;
}

export interface PluginRecordQuery {
  where?: PluginRecordQueryCondition[];
  limit?: number;
  offset?: number;
}

export interface PluginRecordQueryResult {
  items: PluginRecord[];
  limit: number;
  offset: number;
  nextOffset: number | null;
}

export interface PluginCollectionServiceDeps {
  db: Db;
  repository: PluginCollectionRepository;
  quota: PluginQuotaService;
  outbox?: OutboxWriter;
  now?: () => Date;
}

/** JSON collections + documents for plugins, quota-gated and namespace scoped. */
export class PluginCollectionService {
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: PluginCollectionServiceDeps) {
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async createCollection(
    principal: PluginStoragePrincipal,
    input: CreateCollectionInput,
  ): Promise<PluginCollection> {
    const ids = assertPluginPrincipal(principal);
    if (typeof input.name !== "string" || !PLUGIN_COLLECTION_NAME_RE.test(input.name)) {
      throw INVALID("collection name is invalid");
    }
    const indexedFields = validateIndexedFields(input.indexed_fields);
    const quotaRecords =
      input.quota_records === undefined ? null : positiveSafeInt(input.quota_records, "quota_records");
    const quotaBytes =
      input.quota_bytes === undefined ? null : positiveSafeInt(input.quota_bytes, "quota_bytes");

    const pluginQuota = await this.deps.quota.get(ids.orgId, ids.namespaceId, ids.pluginKey);
    if (quotaRecords !== null && quotaRecords > pluginQuota.maxRecords) {
      throw INVALID("collection quota exceeds plugin quota");
    }
    if (quotaBytes !== null && quotaBytes > pluginQuota.maxBytes) {
      throw INVALID("collection quota exceeds plugin quota");
    }

    const publicId = createId();
    const effectiveRecords = quotaRecords ?? pluginQuota.maxRecords;
    const effectiveBytes = quotaBytes ?? pluginQuota.maxBytes;

    let row: PluginCollection;
    try {
      row = await withTransaction(this.deps.db, async (trx) => {
        const inserted = await this.deps.repository.insertCollection(trx, {
          publicId,
          ...ids,
          name: input.name,
          indexedFields,
          quotaRecords,
          quotaBytes,
          createdBy: 0,
        });
        await writeAuditLog(trx, {
          orgId: ids.orgId,
          namespaceId: ids.namespaceId,
          actorId: null,
          action: "plugin.collection.created",
          resourceType: "plugin_collection",
          resourceId: inserted.id,
          after: {
            public_id: inserted.publicId,
            plugin_key: inserted.pluginKey,
            name: inserted.name,
            indexed_field_count: inserted.indexedFields.length,
            quota_records: effectiveRecords,
            quota_bytes: effectiveBytes,
            auth_ref: principal.tokenId ?? null,
          },
        });
        await this.append(trx, inserted, effectiveRecords, effectiveBytes, ids);
        return inserted;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("plugin_collection_exists", 409, "plugin_collection_exists");
      }
      throw error;
    }
    return row;
  }

  async listCollections(principal: PluginStoragePrincipal): Promise<PluginCollection[]> {
    const ids = assertPluginPrincipal(principal);
    return this.deps.repository.listActiveCollections(this.deps.db, ids.orgId, ids.namespaceId, ids.pluginKey);
  }

  async deleteCollection(principal: PluginStoragePrincipal, collectionPublicId: string): Promise<void> {
    const ids = assertPluginPrincipal(principal);
    const collection = await this.deps.repository.findActiveCollection(
      this.deps.db,
      ids.orgId,
      ids.namespaceId,
      ids.pluginKey,
      collectionPublicId,
    );
    if (collection === null) {
      await this.recordDenied(principal, ids, "not_found", { collection_public_id: collectionPublicId });
      throw COLLECTION_MISSING();
    }
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.markCollectionDeleted(trx, collection.id);
      await this.deps.repository.deleteCollectionRecords(trx, collection.id);
      await writeAuditLog(trx, {
        orgId: ids.orgId,
        namespaceId: ids.namespaceId,
        actorId: null,
        action: "plugin.collection.deleted",
        resourceType: "plugin_collection",
        resourceId: collection.id,
        before: { public_id: collection.publicId, status: "active" },
        after: { public_id: collection.publicId, status: "deleted", plugin_key: ids.pluginKey },
      });
    });
  }

  async putRecord(
    principal: PluginStoragePrincipal,
    collectionPublicId: string,
    recordPublicId: string | undefined,
    data: unknown,
  ): Promise<PluginRecord> {
    const ids = assertPluginPrincipal(principal);
    if (!isPlainObject(data)) throw INVALID("record data must be a JSON object");
    let serialized: string;
    try {
      serialized = JSON.stringify(data);
    } catch {
      throw INVALID("record data is not JSON serialisable");
    }
    const byteLength = Buffer.byteLength(serialized, "utf8");
    if (byteLength > MAX_RECORD_BYTES) throw QUOTA_413();

    const collection = await this.deps.repository.findActiveCollection(
      this.deps.db,
      ids.orgId,
      ids.namespaceId,
      ids.pluginKey,
      collectionPublicId,
    );
    if (collection === null) {
      await this.recordDenied(principal, ids, "not_found", { collection_public_id: collectionPublicId });
      throw COLLECTION_MISSING();
    }
    for (const key of Object.keys(data)) {
      if (!collection.indexedFields.includes(key)) {
        await this.recordDenied(principal, ids, "undeclared_field", {
          collection_public_id: collectionPublicId,
          field: key,
        });
        throw UNDECLARED(key);
      }
    }

    try {
      return await withTransaction(this.deps.db, async (trx) => {
        await this.deps.quota.lockCollection(trx, collection.id);
        let existing: PluginRecord | null = null;
        if (recordPublicId !== undefined) {
          existing = await this.deps.repository.findActiveRecord(
            trx,
            ids.orgId,
            ids.namespaceId,
            collection.id,
            recordPublicId,
          );
          if (existing === null) throw RECORD_MISSING();
        }
        await this.deps.quota.assertCollectionRecord(
          {
            orgId: ids.orgId,
            namespaceId: ids.namespaceId,
            pluginKey: ids.pluginKey,
            collectionId: collection.id,
            newRecordBytes: byteLength,
            ...(existing === null ? {} : { excludeRecordId: existing.id }),
          },
          trx,
        );
        const row = existing
          ? await this.deps.repository.updateRecord(trx, existing.id, data, this.clock())
          : await this.deps.repository.insertRecord(trx, {
              publicId: createId(),
              orgId: ids.orgId,
              namespaceId: ids.namespaceId,
              collectionId: collection.id,
              data,
              createdBy: 0,
            });
        await writeAuditLog(trx, {
          orgId: ids.orgId,
          namespaceId: ids.namespaceId,
          actorId: null,
          action: existing ? "plugin.record.updated" : "plugin.record.created",
          resourceType: "plugin_record",
          resourceId: row.id,
          after: {
            public_id: row.publicId,
            collection_public_id: collection.publicId,
            field_count: Object.keys(data).length,
            size_bytes: byteLength,
          },
        });
        return row;
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "plugin_quota_exceeded") {
        await this.recordDenied(principal, ids, "quota_exceeded", {
          collection_public_id: collectionPublicId,
        });
      } else if (error instanceof AppError && error.code === "plugin_record_not_found") {
        await this.recordDenied(principal, ids, "not_found", {
          collection_public_id: collectionPublicId,
          record_public_id: recordPublicId ?? null,
        });
      }
      throw error;
    }
  }

  async queryRecords(
    principal: PluginStoragePrincipal,
    collectionPublicId: string,
    query: PluginRecordQuery,
  ): Promise<PluginRecordQueryResult> {
    const ids = assertPluginPrincipal(principal);
    const collection = await this.deps.repository.findActiveCollection(
      this.deps.db,
      ids.orgId,
      ids.namespaceId,
      ids.pluginKey,
      collectionPublicId,
    );
    if (collection === null) {
      await this.recordDenied(principal, ids, "not_found", { collection_public_id: collectionPublicId });
      throw COLLECTION_MISSING();
    }
    const limit = query.limit === undefined ? 50 : query.limit;
    const offset = query.offset === undefined ? 0 : query.offset;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw INVALID("limit must be 1..100");
    if (!Number.isSafeInteger(offset) || offset < 0) throw INVALID("offset must be non-negative");

    const raw = query.where ?? [];
    if (raw.length > 16) throw INVALID("where supports at most 16 conditions");
    const conditions: ResolvedCondition[] = [];
    for (const condition of raw) {
      if (typeof condition?.field !== "string" || !collection.indexedFields.includes(condition.field)) {
        throw INVALID(`undeclared field: ${String(condition?.field).slice(0, 80)}`);
      }
      if (condition.op !== "eq" && condition.op !== "gte" && condition.op !== "lte") {
        throw INVALID(`invalid operator: ${String(condition.op)}`);
      }
      if (condition.op === "eq") {
        conditions.push({ field: condition.field, op: "eq", value: condition.value, numeric: false });
        continue;
      }
      const numeric = typeof condition.value === "number" && Number.isFinite(condition.value);
      const text = typeof condition.value === "string";
      if (!numeric && !text) throw INVALID("range value must be a number or string");
      conditions.push({
        field: condition.field,
        op: condition.op,
        value: condition.value,
        numeric,
      });
    }

    const items = await this.deps.repository.queryRecords(this.deps.db, {
      orgId: ids.orgId,
      namespaceId: ids.namespaceId,
      collectionId: collection.id,
      conditions,
      limit,
      offset,
    });
    await withTransaction(this.deps.db, (trx) =>
      writeAuditLog(trx, {
        orgId: ids.orgId,
        namespaceId: ids.namespaceId,
        actorId: null,
        action: "plugin.record.queried",
        resourceType: "plugin_collection",
        resourceId: collection.id,
        after: {
          plugin_key: ids.pluginKey,
          collection_public_id: collection.publicId,
          filter_count: conditions.length,
          limit,
          offset,
          result_count: items.length,
        },
      }),
    );
    return {
      items,
      limit,
      offset,
      nextOffset: items.length === limit ? offset + items.length : null,
    };
  }

  async deleteRecord(
    principal: PluginStoragePrincipal,
    collectionPublicId: string,
    recordPublicId: string,
  ): Promise<void> {
    const ids = assertPluginPrincipal(principal);
    const collection = await this.deps.repository.findActiveCollection(
      this.deps.db,
      ids.orgId,
      ids.namespaceId,
      ids.pluginKey,
      collectionPublicId,
    );
    if (collection === null) {
      await this.recordDenied(principal, ids, "not_found", { collection_public_id: collectionPublicId });
      throw COLLECTION_MISSING();
    }
    const record = await this.deps.repository.findActiveRecord(
      this.deps.db,
      ids.orgId,
      ids.namespaceId,
      collection.id,
      recordPublicId,
    );
    if (record === null) {
      await this.recordDenied(principal, ids, "not_found", {
        collection_public_id: collectionPublicId,
        record_public_id: recordPublicId,
      });
      throw RECORD_MISSING();
    }
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.markRecordDeleted(trx, record.id);
      await writeAuditLog(trx, {
        orgId: ids.orgId,
        namespaceId: ids.namespaceId,
        actorId: null,
        action: "plugin.record.deleted",
        resourceType: "plugin_record",
        resourceId: record.id,
        before: { public_id: record.publicId, status: "active" },
        after: { public_id: record.publicId, status: "deleted", collection_public_id: collection.publicId },
      });
    });
  }

  /**
   * Standalone denial audit (its own transaction, so it survives a rolled-back
   * business tx). Uses neutral `auth_ref` because the framework redactor masks
   * any key containing "token".
   */
  private async recordDenied(
    principal: PluginStoragePrincipal,
    ids: { orgId: number; namespaceId: number; pluginKey: string },
    reason: string,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await withTransaction(this.deps.db, (trx) =>
      writeAuditLog(trx, {
        orgId: ids.orgId,
        namespaceId: ids.namespaceId,
        actorId: null,
        action: "plugin.runtime.denied",
        resourceType: "plugin_runtime",
        after: { plugin_key: ids.pluginKey, auth_ref: principal.tokenId ?? null, reason, ...extra },
      }),
    );
  }

  private async append(
    trx: Trx,
    row: PluginCollection,
    quotaRecords: number,
    quotaBytes: number,
    ids: { orgId: number; namespaceId: number },
  ): Promise<void> {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: "plugin_collection.registered",
      event_version: 1,
      aggregate_type: "plugin_collection",
      aggregate_id: String(row.id),
      aggregate_version: 1,
      org_id: String(ids.orgId),
      namespace_id: String(ids.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        collection_public_id: row.publicId,
        plugin_key: row.pluginKey,
        indexed_field_count: row.indexedFields.length,
        quota_records: quotaRecords,
        quota_bytes: quotaBytes,
      },
    };
    await this.outbox.append(trx, event);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "23505";
}
