import {
  AppError,
  createId,
  getRequestContext,
  PostgresOutboxWriter,
  withTransaction,
  writeAuditLog,
  type Db,
  type JobHandler,
  type OutboxWriter,
  type StreamingObjectStoragePort,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { CatalogServicePort, DataClass } from "@corekg/catalog";
import type { StoredFile } from "../domain/storage.js";
import type { FileRepository, Trx } from "./ports.js";

/** Design §8.2: cleanup runs on the shared maintenance queue. */
export const STORAGE_CLEANUP_QUEUE = "maintenance";
export const STORAGE_CLEANUP_JOB_TYPE = "storage_cleanup";

export interface CleanupInput {
  orgId?: number;
  now?: Date;
}

export interface CleanupResult {
  expiredFiles: number;
  purgedObjects: number;
  failed: number;
}

/** Minimal contract the job handler depends on; CleanupService implements it. */
export interface CleanupRunner {
  run(input: CleanupInput): Promise<CleanupResult>;
}

export interface CleanupServiceDeps {
  db: Db;
  repository: FileRepository;
  storage: StreamingObjectStoragePort;
  catalog: CatalogServicePort;
  outbox?: OutboxWriter;
  now?: () => Date;
}

/**
 * Idempotent retention sweep (design §6.2/§8.2): expired rows go
 * active -> expired -> (object deleted) -> deleted with storage_uri=''.
 * Rows already purged carry an empty storage_uri and drop out of the
 * candidate set, so re-runs never double-delete. tombstone_only never
 * touches objects. Per-file failures are counted, never thrown, so one
 * bad object cannot abort the batch; the job retries the rest.
 */
export class CleanupService implements CleanupRunner {
  private readonly repository: FileRepository;
  private readonly storage: StreamingObjectStoragePort;
  private readonly catalog: CatalogServicePort;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: CleanupServiceDeps) {
    this.repository = deps.repository;
    this.storage = deps.storage;
    this.catalog = deps.catalog;
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async run(input: CleanupInput = {}): Promise<CleanupResult> {
    const now = input.now ?? this.clock();
    if (Number.isNaN(now.getTime())) {
      throw new AppError("invalid_argument", 400, "now must be a valid date");
    }
    const orgId = input.orgId;
    if (orgId !== undefined && (!Number.isInteger(orgId) || orgId <= 0)) {
      throw new AppError("invalid_argument", 400, "orgId must be a positive integer");
    }
    const result: CleanupResult = { expiredFiles: 0, purgedObjects: 0, failed: 0 };
    const groups = await this.repository.listRetentionGroups(this.deps.db, orgId);
    for (const group of groups) {
      // retentionClass is free-form varchar; the catalog validates at runtime
      // and an unresolvable class keeps every row in the group untouched.
      let policy: { retainDays: number; deleteMode: string };
      try {
        policy = await this.catalog.resolveRetention({
          orgId: group.orgId,
          namespaceId: group.namespaceId,
          dataClass: group.retentionClass as DataClass,
        });
      } catch {
        result.failed += 1;
        continue;
      }
      let rows: StoredFile[];
      try {
        rows = await this.repository.listRetentionCandidates(this.deps.db, {
          ...group,
          retainDays: policy.retainDays,
          now,
        });
      } catch {
        result.failed += 1;
        continue;
      }
      for (const row of rows) {
        try {
          if (row.status === "active") {
            await this.markExpired(row);
            result.expiredFiles += 1;
          }
          if (policy.deleteMode !== "soft_then_purge") continue;
          result.purgedObjects += await this.purge(row);
        } catch {
          result.failed += 1;
        }
      }
    }
    return result;
  }

  /** Tombstone the file row (and its derivatives) in one transaction. */
  private async markExpired(row: StoredFile): Promise<void> {
    await withTransaction(this.deps.db, async (trx) => {
      await this.repository.markExpired(trx, row.id);
      await this.repository.expireDerivatives(trx, row.id);
      await writeAuditLog(trx, {
        orgId: row.orgId,
        namespaceId: row.namespaceId,
        actorId: 0,
        action: "storage.file.expired",
        resourceType: "storage_file",
        resourceId: row.id,
        before: { public_id: row.publicId, status: row.status },
        after: { public_id: row.publicId, status: "expired", retention_class: row.retentionClass },
      });
    });
  }

  /**
   * Objects are deleted before the row flips (no cross-store transaction);
   * object deletion is idempotent, so a crash between the two steps just
   * re-runs the deletes as no-ops.
   */
  private async purge(row: StoredFile): Promise<number> {
    const derivatives = await this.repository.listPurgeableDerivatives(this.deps.db, row.id);
    let removed = 0;
    if (row.storageUri !== "") {
      await this.storage.delete(this.storage.keyOf(row.storageUri));
      removed += 1;
    }
    for (const derivative of derivatives) {
      await this.storage.delete(this.storage.keyOf(derivative.storageUri));
      removed += 1;
    }
    await withTransaction(this.deps.db, async (trx) => {
      await this.repository.markPurged(trx, row.id);
      await this.repository.purgeDerivatives(trx, row.id);
      await writeAuditLog(trx, {
        orgId: row.orgId,
        namespaceId: row.namespaceId,
        actorId: 0,
        action: "storage.file.purged",
        resourceType: "storage_file",
        resourceId: row.id,
        before: { public_id: row.publicId, status: row.status },
        after: { public_id: row.publicId, status: "deleted", purged_objects: removed },
      });
      await this.appendDeleted(trx, row);
    });
    return removed;
  }

  /** Metadata-only integration event; consumers invalidate by file_public_id. */
  private async appendDeleted(trx: Trx, row: StoredFile): Promise<void> {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: "storage.file.deleted",
      event_version: 1,
      aggregate_type: "storage_file",
      aggregate_id: String(row.id),
      aggregate_version: 2,
      org_id: String(row.orgId),
      namespace_id: String(row.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: { file_public_id: row.publicId, reason: "retention_purge" },
    };
    await this.outbox.append(trx, event);
  }
}

/**
 * Job payload: `{ orgId?: number; now?: ISO string }` — empty payload sweeps
 * every org. A partial failure throws so the JobRuntime retries the sweep.
 */
export function createStorageCleanupHandler(deps: { cleanup: CleanupRunner }): JobHandler {
  return async (job) => {
    const payload = (job.payload ?? {}) as { orgId?: unknown; now?: unknown };
    const input: CleanupInput = {};
    if (payload.orgId !== undefined && payload.orgId !== null) {
      if (!Number.isInteger(payload.orgId) || (payload.orgId as number) <= 0) {
        throw new Error("storage_cleanup_org_id_invalid");
      }
      input.orgId = payload.orgId as number;
    }
    if (payload.now !== undefined && payload.now !== null) {
      const now = new Date(payload.now as string | number);
      if (Number.isNaN(now.getTime())) {
        throw new Error("storage_cleanup_now_invalid");
      }
      input.now = now;
    }
    const result = await deps.cleanup.run(input);
    if (result.failed > 0) {
      throw new Error(
        `storage_cleanup_incomplete expired=${result.expiredFiles} purged=${result.purgedObjects} failed=${result.failed}`,
      );
    }
  };
}
