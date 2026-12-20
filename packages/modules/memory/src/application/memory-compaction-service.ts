import { createHash } from "node:crypto";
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
} from "@corekg/framework";
import type { CatalogServicePort, RetentionPolicyValue } from "@corekg/catalog";
import type { EventEnvelope, EventType } from "@corekg/contracts";
import {
  maxSensitivity,
  retentionClassFor,
  type MemoryItem,
  type SensitivityLevel,
} from "../domain/memory.js";
import type { MemoryRepository, MemoryScopeIdentity, Trx } from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

const sha256 = (content: string): string =>
  createHash("sha256").update(content, "utf8").digest("hex");

const DAY_MS = 86_400_000;

/** Design §8.2: compaction runs on the shared maintenance queue. */
export const MEMORY_COMPACTION_JOB_TYPE = "memory_compaction";
export const MEMORY_COMPACTION_QUEUE = "maintenance";

/** Design §10.3 thresholds (ruling 2026-12-20, plan Task 6). */
export const COMPACTION_IDLE_DAYS = 30;
export const LOW_IMPORTANCE_THRESHOLD = 0.3;
export const DECAY_IDLE_DAYS = 90;
export const DECAY_FACTOR = 0.5;
export const ARCHIVE_IMPORTANCE_THRESHOLD = 0.1;
export const SUMMARY_MAX_CHARS = 20_000;
export const DEFAULT_COMPACTION_LIMIT = 1000;

export interface MemoryCompactionInput {
  orgId?: number;
  now?: Date;
  limit?: number;
}

export interface MemoryCompactionResult {
  summarized: number;
  decayed: number;
  archived: number;
  forgotten: number;
}

/** Minimal contract the job handler depends on; MemoryCompactionService implements it. */
export interface MemoryCompactionRunner {
  run(input: MemoryCompactionInput): Promise<MemoryCompactionResult>;
}

export interface MemoryCompactionServiceDeps {
  db: Db;
  repository: MemoryRepository;
  catalog: CatalogServicePort;
  outbox?: OutboxWriter;
  now?: () => Date;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

const ageDays = (since: Date, now: Date): number => (now.getTime() - since.getTime()) / DAY_MS;

/**
 * Retention/compaction/decay sweep (design §6.3/§10.3):
 * 1) retention-expired active rows are forgotten (soft_then_purge, vector
 *    projections dropped) or archived (tombstone_only);
 * 2) stale/low-importance episodic rows in the same scope merge into one
 *    summary item; semantic/procedural rows are never merged;
 * 3) long-idle episodic/summary rows decay their scores and archive below
 *    threshold.
 * Each row/group commits on its own, so a failure mid-sweep keeps completed
 * work and a retry stays idempotent (processed rows leave the active set).
 * Events/audits carry ids, hashes and statuses only — never content.
 */
export class MemoryCompactionService implements MemoryCompactionRunner {
  private readonly repository: MemoryRepository;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: MemoryCompactionServiceDeps) {
    this.repository = deps.repository;
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async run(input: MemoryCompactionInput = {}): Promise<MemoryCompactionResult> {
    const now = input.now ?? this.clock();
    if (Number.isNaN(now.getTime())) throw INVALID("now must be a valid date");
    const orgId = input.orgId;
    if (orgId !== undefined && (!Number.isInteger(orgId) || orgId <= 0)) {
      throw INVALID("orgId must be a positive integer");
    }
    const limit = input.limit ?? DEFAULT_COMPACTION_LIMIT;
    if (!Number.isInteger(limit) || limit <= 0) {
      throw INVALID("limit must be a positive integer");
    }
    const result: MemoryCompactionResult = { summarized: 0, decayed: 0, archived: 0, forgotten: 0 };
    // Policy memoization is run-scoped: catalog override changes are observed
    // by the next sweep instead of being cached for the worker's lifetime.
    const policies = new Map<string, RetentionPolicyValue>();
    const work = (): number => result.forgotten + result.archived + result.summarized + result.decayed;

    // Keyset-pagination scan: `limit` bounds the state changes executed, while
    // the cursor walks past non-actionable rows so higher ids never starve.
    const candidates: MemoryItem[] = [];
    let afterId = 0;
    for (;;) {
      const page = await this.repository.listActiveForMaintenance(
        this.deps.db,
        orgId === undefined ? { afterId, limit } : { orgId, afterId, limit },
      );
      for (const row of page) {
        if (work() >= limit) break;
        const policy = await this.policyFor(row, policies);
        if (!this.isExpired(row, policy, now)) {
          candidates.push(row);
          continue;
        }
        if (policy.deleteMode === "soft_then_purge") {
          await this.purge(row, now);
          result.forgotten += 1;
        } else {
          await this.archiveExpired(row, now);
          result.archived += 1;
        }
      }
      const last = page[page.length - 1];
      if (last === undefined || work() >= limit || page.length < limit) break;
      afterId = last.id;
    }

    const processed = new Set<number>();
    for (const group of this.compactionGroups(candidates, now)) {
      if (work() >= limit) break;
      await this.compact(group, now);
      for (const member of group.items) processed.add(member.id);
      result.summarized += 1;
    }

    for (const row of candidates) {
      if (processed.has(row.id)) continue;
      if (row.memoryType !== "episodic" && row.memoryType !== "summary") continue;
      const idle = row.lastAccessedAt ?? row.updatedAt;
      if (ageDays(idle, now) < DECAY_IDLE_DAYS) continue;
      const importance = round4(row.importance * DECAY_FACTOR);
      const confidence = round4(row.confidence * DECAY_FACTOR);
      const archived = importance < ARCHIVE_IMPORTANCE_THRESHOLD || confidence < ARCHIVE_IMPORTANCE_THRESHOLD;
      const versionNo = await this.repository.currentVersionNo(this.deps.db, row.id);
      await withTransaction(this.deps.db, async (trx) => {
        await this.repository.decay(trx, {
          memoryId: row.id,
          importance,
          confidence,
          status: archived ? "archived" : "active",
          now,
        });
        await writeAuditLog(trx, {
          orgId: row.orgId,
          namespaceId: row.namespaceId,
          actorId: 0,
          action: archived ? "memory.item.archived" : "memory.item.decayed",
          resourceType: "memory_item",
          resourceId: row.id,
          before: { public_id: row.publicId, importance: row.importance, confidence: row.confidence },
          after: {
            public_id: row.publicId,
            memory_type: row.memoryType,
            importance,
            confidence,
            status: archived ? "archived" : "active",
            reason: "idle_decay",
          },
        });
        await this.emit(trx, "memory.item.corrected", row, now, {
          contentHash: row.contentHash,
          versionNo,
          status: archived ? "archived" : "active",
        });
      });
      if (archived) result.archived += 1;
      else result.decayed += 1;
    }
    return result;
  }

  private async policyFor(row: MemoryItem, policies: Map<string, RetentionPolicyValue>): Promise<RetentionPolicyValue> {
    const key = `${row.orgId}:${row.namespaceId}:${row.retentionClass}`;
    const cached = policies.get(key);
    if (cached !== undefined) return cached;
    const policy = await this.deps.catalog.resolveRetention({
      orgId: row.orgId,
      namespaceId: row.namespaceId,
      dataClass: row.retentionClass,
    });
    policies.set(key, policy);
    return policy;
  }

  /** Explicit expires_at wins; otherwise the resolved retain window from updated_at. */
  private isExpired(row: MemoryItem, policy: RetentionPolicyValue, now: Date): boolean {
    if (row.expiresAt !== null) return row.expiresAt.getTime() <= now.getTime();
    return row.updatedAt.getTime() + policy.retainDays * DAY_MS <= now.getTime();
  }

  private async purge(row: MemoryItem, now: Date): Promise<void> {
    await withTransaction(this.deps.db, async (trx) => {
      await this.repository.forget(trx, row.id);
      await writeAuditLog(trx, {
        orgId: row.orgId,
        namespaceId: row.namespaceId,
        actorId: 0,
        action: "memory.item.forgotten",
        resourceType: "memory_item",
        resourceId: row.id,
        before: { public_id: row.publicId, status: row.status },
        after: {
          public_id: row.publicId,
          status: "forgotten",
          scope_type: row.scopeType,
          memory_type: row.memoryType,
          reason: "retention_expiry",
        },
      });
      await this.emit(trx, "memory.item.forgotten", row, now);
    });
  }

  private async archiveExpired(row: MemoryItem, now: Date): Promise<void> {
    const versionNo = await this.repository.currentVersionNo(this.deps.db, row.id);
    await withTransaction(this.deps.db, async (trx) => {
      await this.repository.archive(trx, row.id);
      await writeAuditLog(trx, {
        orgId: row.orgId,
        namespaceId: row.namespaceId,
        actorId: 0,
        action: "memory.item.archived",
        resourceType: "memory_item",
        resourceId: row.id,
        before: { public_id: row.publicId, status: row.status },
        after: {
          public_id: row.publicId,
          status: "archived",
          scope_type: row.scopeType,
          memory_type: row.memoryType,
          reason: "retention_tombstone",
        },
      });
      await this.emit(trx, "memory.item.corrected", row, now, {
        contentHash: row.contentHash,
        versionNo,
        status: "archived",
      });
    });
  }

  /** Eligible active episodic rows, grouped by exact subject scope (rows = non-expired candidates). */
  private compactionGroups(
    rows: MemoryItem[],
    now: Date,
  ): Array<{ scope: MemoryScopeIdentity; items: MemoryItem[] }> {
    const groups = new Map<string, MemoryItem[]>();
    for (const row of rows) {
      const eligible =
        ageDays(row.updatedAt, now) >= COMPACTION_IDLE_DAYS || row.importance < LOW_IMPORTANCE_THRESHOLD;
      if (row.memoryType !== "episodic" || !eligible) continue;
      const key = [
        row.orgId,
        row.scopeType,
        row.subjectUserId ?? "",
        row.subjectAgentId ?? "",
        row.namespaceId,
      ].join("|");
      const bucket = groups.get(key);
      if (bucket === undefined) groups.set(key, [row]);
      else bucket.push(row);
    }
    const out: Array<{ scope: MemoryScopeIdentity; items: MemoryItem[] }> = [];
    for (const items of groups.values()) {
      if (items.length < 2) continue;
      const first = items[0]!;
      out.push({
        scope: {
          scopeType: first.scopeType,
          subjectUserId: first.subjectUserId,
          subjectAgentId: first.subjectAgentId,
          namespaceId: first.namespaceId,
        },
        items,
      });
    }
    return out;
  }

  private async compact(
    group: { scope: MemoryScopeIdentity; items: MemoryItem[] },
    now: Date,
  ): Promise<void> {
    const members = group.items;
    const content = members.map((m) => m.content).join("\n").slice(0, SUMMARY_MAX_CHARS);
    const contentHash = sha256(content);
    const sensitivity = members.reduce<SensitivityLevel>((best, m) => maxSensitivity(best, m.sensitivity), "public");
    const importance = round4(members.reduce((sum, m) => sum + m.importance, 0) / members.length);
    const confidence = round4(members.reduce((sum, m) => sum + m.confidence, 0) / members.length);
    const provenance: Record<string, unknown> = {
      merged_memory_ids: members.map((m) => m.publicId),
      source: "compaction",
    };
    const structured: Record<string, unknown> = {};
    await withTransaction(this.deps.db, async (trx) => {
      const versionNos = new Map<number, number>();
      for (const member of members) {
        versionNos.set(member.id, await this.repository.currentVersionNo(trx, member.id));
      }
      const summary = await this.repository.create(
        trx,
        {
          publicId: createId(),
          orgId: members[0]!.orgId,
          scope: group.scope,
          memoryType: "summary",
          content,
          structured,
          contentHash,
          importance,
          confidence,
          sensitivity,
          provenance,
          validFrom: now,
          expiresAt: null,
          retentionClass: retentionClassFor({ scopeType: group.scope.scopeType, memoryType: "summary" }),
          createdBy: 0,
        },
        {
          publicId: createId(),
          content,
          structured,
          contentHash,
          importance,
          confidence,
          sensitivity,
          provenance,
          createdBy: 0,
        },
      );
      for (const member of members) {
        await this.repository.supersede(trx, member.id, summary.id, now);
        await this.emit(trx, "memory.item.corrected", member, now, {
          contentHash: member.contentHash,
          versionNo: versionNos.get(member.id) ?? 1,
          status: "superseded",
        });
      }
      await writeAuditLog(trx, {
        orgId: summary.orgId,
        namespaceId: summary.namespaceId,
        actorId: 0,
        action: "memory.item.summarized",
        resourceType: "memory_item",
        resourceId: summary.id,
        after: {
          public_id: summary.publicId,
          merged_memory_ids: provenance["merged_memory_ids"],
          merged_count: members.length,
          scope_type: group.scope.scopeType,
          memory_type: "summary",
          sensitivity,
          content_hash: contentHash,
        },
      });
      await this.emit(trx, "memory.item.written", summary, now, {
        contentHash,
        versionNo: 1,
        status: summary.status,
      });
    });
  }

  /** Same envelope shape as MemoryWriteService.append: registered schema fields only. */
  private async emit(
    trx: Trx,
    eventType: EventType,
    item: MemoryItem,
    occurredAt: Date,
    version?: { contentHash: string; versionNo: number; status: string },
  ): Promise<void> {
    const payload: Record<string, unknown> = {
      memory_id: String(item.id),
      scope_type: item.scopeType,
      memory_type: item.memoryType,
      ...(version
        ? { content_hash: version.contentHash, version_no: version.versionNo, status: version.status }
        : {}),
    };
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: "memory_item",
      aggregate_id: String(item.id),
      aggregate_version: version?.versionNo ?? 1,
      org_id: String(item.orgId),
      namespace_id: String(item.namespaceId),
      occurred_at: occurredAt.toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload,
    };
    await this.outbox.append(trx, event);
  }
}

/**
 * Job payload: `{ orgId?; now?; limit? }`. Empty payload sweeps every org in
 * batches of DEFAULT_COMPACTION_LIMIT; failures throw so the JobRuntime retries.
 */
export function createMemoryCompactionHandler(deps: { service: MemoryCompactionRunner }): JobHandler {
  return async (job) => {
    if (
      job.payload !== undefined &&
      job.payload !== null &&
      (typeof job.payload !== "object" || Array.isArray(job.payload))
    ) {
      throw INVALID("payload");
    }
    const payload = (job.payload ?? {}) as { orgId?: unknown; now?: unknown; limit?: unknown };
    const input: MemoryCompactionInput = {};
    if (payload.orgId !== undefined && payload.orgId !== null) {
      if (!Number.isInteger(payload.orgId) || (payload.orgId as number) <= 0) {
        throw INVALID("memory_compaction_org_id_invalid");
      }
      input.orgId = payload.orgId as number;
    }
    if (payload.now !== undefined && payload.now !== null) {
      if (typeof payload.now !== "string" && typeof payload.now !== "number") {
        throw INVALID("memory_compaction_now_invalid");
      }
      const now = new Date(payload.now);
      if (Number.isNaN(now.getTime())) throw INVALID("memory_compaction_now_invalid");
      input.now = now;
    }
    if (payload.limit !== undefined && payload.limit !== null) {
      if (!Number.isInteger(payload.limit) || (payload.limit as number) <= 0) {
        throw INVALID("memory_compaction_limit_invalid");
      }
      input.limit = payload.limit as number;
    }
    await deps.service.run(input);
  };
}
