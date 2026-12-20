import { AppError, withTransaction, writeAuditLog, type Db, type OutboxWriter } from "@corekg/framework";
import {
  PLUGIN_DEFAULT_MAX_BYTES,
  PLUGIN_DEFAULT_MAX_RECORDS,
  type PluginQuota,
} from "../domain/plugin-storage.js";
import type { Executor, PluginQuotaRepository, PluginStoragePrincipal, Trx } from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const QUOTA = (status: number): AppError =>
  new AppError("plugin_quota_exceeded", status, "plugin_quota_exceeded");
const COLLECTION_MISSING = (): AppError =>
  new AppError("plugin_collection_not_found", 404, "plugin_collection_not_found");

/** Positive safe integer within a bound; throws invalid_argument otherwise. */
export function positiveSafeInt(value: unknown, field: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > max) {
    throw INVALID(`${field} must be a positive safe integer`);
  }
  return value;
}

/**
 * Validates the structural plugin principal (R9). orgId/namespaceId must be
 * positive ints; pluginKey is a non-empty, untrimmed-stable, whitespace-free
 * token of at most 128 chars. Returns the normalised ids for scoped SQL.
 */
export function assertPluginPrincipal(
  principal: PluginStoragePrincipal | undefined,
): { orgId: number; namespaceId: number; pluginKey: string } {
  if (principal === null || typeof principal !== "object") throw INVALID("principal is required");
  if (!Number.isSafeInteger(principal.orgId) || principal.orgId <= 0) {
    throw INVALID("orgId must be a positive integer");
  }
  if (!Number.isSafeInteger(principal.namespaceId) || principal.namespaceId <= 0) {
    throw INVALID("namespaceId must be a positive integer");
  }
  const key = principal.pluginKey;
  if (
    typeof key !== "string" ||
    key.length === 0 ||
    key.length > 128 ||
    key !== key.trim() ||
    /\s/.test(key)
  ) {
    throw INVALID("pluginKey is invalid");
  }
  return { orgId: principal.orgId, namespaceId: principal.namespaceId, pluginKey: key };
}

export interface PluginQuotaServiceDeps {
  db: Db;
  repository: PluginQuotaRepository;
  outbox?: OutboxWriter;
  now?: () => Date;
}

/** Per namespace+plugin ceilings for plugin files and JSON records. */
export class PluginQuotaService {
  private readonly clock: () => Date;

  constructor(private readonly deps: PluginQuotaServiceDeps) {
    this.clock = deps.now ?? (() => new Date());
  }

  async get(orgId: number, namespaceId: number, pluginKey: string): Promise<PluginQuota> {
    const ids = assertPluginPrincipal({ orgId, namespaceId, pluginKey });
    return this.findOrThrowDefault(this.deps.db, ids);
  }

  async set(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
    actorId: number;
    maxBytes: number;
    maxRecords: number;
  }): Promise<PluginQuota> {
    const ids = assertPluginPrincipal(input);
    if (!Number.isSafeInteger(input.actorId) || input.actorId < 0) {
      throw INVALID("actorId must be a non-negative integer");
    }
    const maxBytes = positiveSafeInt(input.maxBytes, "maxBytes");
    const maxRecords = positiveSafeInt(input.maxRecords, "maxRecords");
    return withTransaction(this.deps.db, async (trx) => {
      const before = await this.deps.repository.find(trx, ids.orgId, ids.namespaceId, ids.pluginKey);
      const row = await this.deps.repository.upsert(trx, {
        ...ids,
        maxBytes,
        maxRecords,
        actorId: input.actorId,
      });
      await writeAuditLog(trx, {
        orgId: ids.orgId,
        namespaceId: ids.namespaceId,
        actorId: input.actorId,
        action: "plugin.quota.updated",
        resourceType: "plugin_storage_quota",
        resourceId: row.id,
        before: before === null ? null : quotaFields(before),
        after: quotaFields(row),
      });
      return row;
    });
  }

  /** Remaining file bytes for the streaming limit: maxBytes - active file bytes, clamped >=0. */
  async remainingFileBytes(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<{ remainingBytes: number; maxBytes: number }> {
    const ids = assertPluginPrincipal(input);
    const quota = await this.findOrThrowDefault(this.deps.db, ids);
    const used = await this.deps.repository.sumActiveFileBytes(
      this.deps.db,
      ids.orgId,
      ids.namespaceId,
      ids.pluginKey,
    );
    return { maxBytes: quota.maxBytes, remainingBytes: Math.max(0, quota.maxBytes - used) };
  }

  /** Serialises concurrent uploads for the same plugin; call inside a transaction. */
  async lockFileUpload(trx: Trx, ids: PluginStoragePrincipal): Promise<void> {
    const scope = assertPluginPrincipal(ids);
    await this.deps.repository.lockQuota(trx, scope.orgId, scope.namespaceId, scope.pluginKey);
  }

  /** File byte quota recheck (413). Uses the caller's executor for a consistent read. */
  async assertFileUpload(
    input: { orgId: number; namespaceId: number; pluginKey: string; sizeBytes: number },
    executorOrTrx?: Executor,
  ): Promise<void> {
    const ids = assertPluginPrincipal(input);
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 0) {
      throw INVALID("sizeBytes must be a non-negative integer");
    }
    const executor = executorOrTrx ?? this.deps.db;
    const quota = await this.findOrThrowDefault(executor, ids);
    const used = await this.deps.repository.sumActiveFileBytes(
      executor,
      ids.orgId,
      ids.namespaceId,
      ids.pluginKey,
    );
    if (used + input.sizeBytes > quota.maxBytes) throw QUOTA(413);
  }

  /** Collection record count/byte quota (409). Reads on the caller's executor. */
  async assertCollectionRecord(
    input: {
      orgId: number;
      namespaceId: number;
      pluginKey: string;
      collectionId: number;
      newRecordBytes: number;
      excludeRecordId?: number;
    },
    executorOrTrx?: Executor,
  ): Promise<void> {
    const ids = assertPluginPrincipal(input);
    const collectionId = positiveSafeInt(input.collectionId, "collectionId");
    if (!Number.isSafeInteger(input.newRecordBytes) || input.newRecordBytes < 0) {
      throw INVALID("newRecordBytes must be a non-negative integer");
    }
    const executor = executorOrTrx ?? this.deps.db;
    const collection = await this.deps.repository.findCollectionQuota(
      executor,
      ids.orgId,
      ids.namespaceId,
      ids.pluginKey,
      collectionId,
    );
    if (collection === null) throw COLLECTION_MISSING();
    const quota = await this.findOrThrowDefault(executor, ids);
    const maxRecords = Math.min(collection.quotaRecords ?? quota.maxRecords, quota.maxRecords);
    const maxBytes = Math.min(collection.quotaBytes ?? quota.maxBytes, quota.maxBytes);
    const stats = await this.deps.repository.recordStats(
      executor,
      collectionId,
      input.excludeRecordId ?? null,
    );
    if (stats.count + 1 > maxRecords || stats.bytes + input.newRecordBytes > maxBytes) {
      throw QUOTA(409);
    }
  }

  async lockCollection(trx: Trx, collectionId: number): Promise<void> {
    await this.deps.repository.lockCollection(trx, positiveSafeInt(collectionId, "collectionId"));
  }

  private findOrThrowDefault(
    executor: Executor,
    ids: { orgId: number; namespaceId: number; pluginKey: string },
  ): Promise<PluginQuota> {
    return this.deps.repository
      .find(executor, ids.orgId, ids.namespaceId, ids.pluginKey)
      .then(
        (row) =>
          row ?? {
            id: 0,
            orgId: ids.orgId,
            namespaceId: ids.namespaceId,
            pluginKey: ids.pluginKey,
            maxBytes: PLUGIN_DEFAULT_MAX_BYTES,
            maxRecords: PLUGIN_DEFAULT_MAX_RECORDS,
            status: "active",
            createdAt: this.clock(),
            updatedAt: this.clock(),
          },
      );
  }
}

function quotaFields(row: PluginQuota): Record<string, unknown> {
  return { plugin_key: row.pluginKey, max_bytes: row.maxBytes, max_records: row.maxRecords };
}
