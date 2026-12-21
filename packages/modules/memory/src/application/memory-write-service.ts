import { createHash } from "node:crypto";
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
import type { CatalogServicePort } from "@corekg/catalog";
import type { AgentDirectory } from "@corekg/chat";
import type { EventEnvelope, EventType } from "@corekg/contracts";
import { SENSITIVITY_LEVELS } from "@corekg/permission";
import {
  DEFAULT_CONFIDENCE,
  DEFAULT_IMPORTANCE,
  MEMORY_TYPES,
  MIN_AUTO_CONFIDENCE,
  retentionClassFor,
  resolveSensitivity,
  type MemoryItem,
} from "../domain/memory.js";
import type {
  CorrectMemoryInput,
  MemoryActor,
  MemoryConflictPort,
  MemoryEmbeddingIndexer,
  MemoryNamespaceAccess,
  MemoryRepository,
  MemoryScopeIdentity,
  MemoryScopeRef,
  MemoryWriteResult,
  NewMemoryVersion,
  Trx,
  WriteMemoryInput,
} from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const FORBIDDEN = (reason: string): AppError => new AppError("permission_denied", 403, reason);
const NOT_FOUND = (): AppError =>
  new AppError("memory_item_not_found", 404, "memory_item_not_found");

const sha256 = (content: string): string =>
  createHash("sha256").update(content, "utf8").digest("hex");

export interface MemoryWriteServiceDeps {
  db: Db;
  repository: MemoryRepository;
  catalog?: CatalogServicePort;
  now?: () => Date;
  conflict?: MemoryConflictPort;
  namespaceAccess?: MemoryNamespaceAccess;
  agentDirectory?: AgentDirectory;
  /** Post-commit vector projection (Task 7); failures degrade, never fail the write. */
  embedding?: MemoryEmbeddingIndexer;
  logger?: { warn(obj: unknown, msg: string): void };
}

/**
 * Authoritative memory writer (design §10.2): scope validation, dedupe,
 * versioned conflict supersede, sensitivity inheritance, audit and Outbox.
 * Events/audits carry ids, scope, type, hash and version only — never content.
 */
export class MemoryWriteService {
  private readonly repository: MemoryRepository;
  private readonly conflict: MemoryConflictPort;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: MemoryWriteServiceDeps) {
    this.repository = deps.repository;
    this.conflict = deps.conflict ?? deps.repository;
    this.outbox = new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async write(actor: MemoryActor, input: WriteMemoryInput): Promise<MemoryWriteResult> {
    if (input.content.length === 0) throw INVALID("content is required");
    if (!(MEMORY_TYPES as readonly string[]).includes(input.memoryType)) {
      throw INVALID(`unknown memory_type: ${input.memoryType}`);
    }
    await this.requireNamespace(actor, "write");
    const scope = await this.resolveScope(actor, input.scope);
    const confidence = input.confidence ?? DEFAULT_CONFIDENCE;
    if (confidence < MIN_AUTO_CONFIDENCE) {
      await withTransaction(this.deps.db, (trx) =>
        writeAuditLog(trx, {
          orgId: actor.orgId,
          namespaceId: actor.namespaceId,
          actorId: actor.userId,
          action: "memory.write.skipped",
          resourceType: "memory_item",
          after: {
            reason: "low_confidence",
            scope_type: scope.scopeType,
            memory_type: input.memoryType,
            content_hash: sha256(input.content),
            confidence,
          },
        }),
      );
      return { skipped: "low_confidence" };
    }
    const contentHash = sha256(input.content);
    const sensitivity = resolveSensitivity(input.sensitivity, input.provenance);
    const structured = input.structured ?? {};
    const provenance = input.provenance ?? {};
    const importance = input.importance ?? DEFAULT_IMPORTANCE;
    const now = this.clock();
    const committed = await withTransaction(this.deps.db, async (trx) => {
      await this.repository.lockWrite(trx, { orgId: actor.orgId, scope, contentHash });
      const duplicate = await this.repository.findActiveByHash(trx, {
        orgId: actor.orgId,
        scope,
        contentHash,
      });
      if (duplicate !== null) {
        // Namespace re-hits still (idempotently) re-register: a registerAsset
        // that failed after an earlier commit recovers on retry.
        return {
          result: { deduplicated: true, item: duplicate } as MemoryWriteResult,
          registered: scope.scopeType === "namespace",
          indexed: false,
          item: duplicate,
        };
      }
      const conflicting = await this.conflict.findSimilarConflict(trx, {
        orgId: actor.orgId,
        scope,
        memoryType: input.memoryType,
        content: input.content,
      });
      const version: NewMemoryVersion = {
        publicId: createId(),
        content: input.content,
        structured,
        contentHash,
        importance,
        confidence,
        sensitivity,
        provenance,
        createdBy: actor.userId,
      };
      let item: MemoryItem;
      let versionNo: number;
      if (conflicting !== null) {
        const appended = await this.repository.appendVersion(trx, {
          memoryId: conflicting.id,
          version,
          current: { content: input.content, structured, contentHash, importance, confidence, sensitivity },
          validFrom: now,
        });
        item = appended.item;
        versionNo = appended.versionNo;
      } else {
        item = await this.repository.create(
          trx,
          {
            publicId: createId(),
            orgId: actor.orgId,
            scope,
            memoryType: input.memoryType,
            content: input.content,
            structured,
            contentHash,
            importance,
            confidence,
            sensitivity,
            provenance,
            validFrom: now,
            expiresAt: null,
            retentionClass: retentionClassFor({ scopeType: scope.scopeType, memoryType: input.memoryType }),
            createdBy: actor.userId,
          },
          version,
        );
        versionNo = 1;
      }
      await writeAuditLog(trx, {
        orgId: actor.orgId,
        namespaceId: actor.namespaceId,
        actorId: actor.userId,
        action: "memory.item.written",
        resourceType: "memory_item",
        resourceId: item.id,
        before:
          conflicting === null
            ? null
            : { public_id: conflicting.publicId, content_hash: conflicting.contentHash },
        after: {
          public_id: item.publicId,
          scope_type: scope.scopeType,
          memory_type: input.memoryType,
          content_hash: contentHash,
          version_no: versionNo,
          sensitivity,
          status: item.status,
          conflict: conflicting !== null,
        },
      });
      await this.append(trx, "memory.item.written", actor, item, { contentHash, versionNo, status: item.status });
      return {
        result: { deduplicated: false, conflict: conflicting !== null, item, versionNo } as MemoryWriteResult,
        registered: scope.scopeType === "namespace",
        indexed: true,
        item,
      };
    });
    if (committed.registered && this.deps.catalog !== undefined) {
      // registerAsset opens its own transaction, so it runs after this memory
      // tx commits. It is idempotent per (owner_module, owner_key); propagating
      // a failure lets a retry dedupe the write and re-attempt registration.
      await this.deps.catalog.registerAsset({
        orgId: actor.orgId,
        namespaceId: actor.namespaceId,
        assetType: "memory_space",
        ownerModule: "memory",
        ownerKey: actor.namespacePublicId ?? String(actor.namespaceId),
        displayName: `Memory space ${actor.namespacePublicId ?? actor.namespaceId}`,
        retentionClass: "memory_shared",
        sensitivity,
        createdBy: actor.userId,
      });
    }
    if (committed.indexed) await this.indexAfterWrite(actor.orgId, committed.item);
    return committed.result;
  }

  async correct(actor: MemoryActor, publicId: string, patch: CorrectMemoryInput): Promise<MemoryItem> {
    await this.requireNamespace(actor, "write");
    if (Object.keys(patch).length === 0) throw INVALID("at least one field required");
    if (patch.content !== undefined && patch.content.length === 0) {
      throw INVALID("content must not be empty");
    }
    if (patch.sensitivity !== undefined && !SENSITIVITY_LEVELS.includes(patch.sensitivity)) {
      throw INVALID(`unknown sensitivity: ${patch.sensitivity}`);
    }
    const updated = await withTransaction(this.deps.db, async (trx) => {
      const item = await this.repository.findByPublicId(trx, actor.orgId, publicId);
      if (item === null || item.status !== "active") throw NOT_FOUND();
      await this.requireOwnership(actor, item, true);
      const content = patch.content ?? item.content;
      const current = {
        content,
        structured: patch.structured ?? item.structured,
        contentHash: patch.content === undefined ? item.contentHash : sha256(patch.content),
        importance: patch.importance ?? item.importance,
        confidence: patch.confidence ?? item.confidence,
        sensitivity: patch.sensitivity ?? item.sensitivity,
      };
      const { item: updated, versionNo } = await this.repository.appendVersion(trx, {
        memoryId: item.id,
        version: {
          publicId: createId(),
          content: current.content,
          structured: current.structured,
          contentHash: current.contentHash,
          importance: current.importance,
          confidence: current.confidence,
          sensitivity: current.sensitivity,
          provenance: item.provenance,
          createdBy: actor.userId,
        },
        current,
        validFrom: item.validFrom,
      });
      await writeAuditLog(trx, {
        orgId: actor.orgId,
        namespaceId: actor.namespaceId,
        actorId: actor.userId,
        action: "memory.item.corrected",
        resourceType: "memory_item",
        resourceId: item.id,
        before: { public_id: item.publicId, content_hash: item.contentHash },
        after: {
          public_id: updated.publicId,
          scope_type: updated.scopeType,
          memory_type: updated.memoryType,
          content_hash: current.contentHash,
          version_no: versionNo,
          sensitivity: current.sensitivity,
          status: updated.status,
        },
      });
      await this.append(trx, "memory.item.corrected", actor, updated, {
        contentHash: current.contentHash,
        versionNo,
        status: updated.status,
      });
      return updated;
    });
    await this.indexAfterWrite(actor.orgId, updated);
    return updated;
  }

  async forget(actor: MemoryActor, publicId: string): Promise<void> {
    await this.requireNamespace(actor, "write");
    await withTransaction(this.deps.db, async (trx) => {
      const item = await this.repository.findByPublicId(trx, actor.orgId, publicId);
      // Design §10.1: the owner may forget even after the agent was archived.
      if (item === null || item.status === "forgotten") throw NOT_FOUND();
      await this.requireOwnership(actor, item, false);
      await this.repository.forget(trx, item.id);
      await writeAuditLog(trx, {
        orgId: actor.orgId,
        namespaceId: actor.namespaceId,
        actorId: actor.userId,
        action: "memory.item.forgotten",
        resourceType: "memory_item",
        resourceId: item.id,
        before: { public_id: item.publicId, status: item.status },
        after: {
          public_id: item.publicId,
          status: "forgotten",
          scope_type: item.scopeType,
          memory_type: item.memoryType,
        },
      });
      await this.append(trx, "memory.item.forgotten", actor, item);
    });
  }

  /**
   * Task 7 write hook: best-effort vector projection after commit. The reembed
   * job is the recovery path, so any failure (or absence of a logger) stays silent.
   */
  private async indexAfterWrite(orgId: number, item: MemoryItem): Promise<void> {
    if (this.deps.embedding === undefined) return;
    try {
      await this.deps.embedding.indexItem({ orgId, item });
    } catch (error) {
      this.deps.logger?.warn({ err: error, memory_id: item.id }, "memory_embedding_index_failed");
    }
  }

  private async requireNamespace(actor: MemoryActor, action: "read" | "write"): Promise<void> {
    if (this.deps.namespaceAccess === undefined) {
      throw FORBIDDEN("namespace_access_unavailable");
    }
    if (!(await this.deps.namespaceAccess.require({ actor, action }))) {
      throw FORBIDDEN("namespace_denied");
    }
  }

  /** Design §10.1: subjects derive from the actor; explicit refs must match. */
  private async resolveScope(actor: MemoryActor, ref: MemoryScopeRef): Promise<MemoryScopeIdentity> {
    if (ref.userId !== undefined && ref.userId !== actor.userId) throw FORBIDDEN("subject_mismatch");
    if (ref.agentId !== undefined && ref.agentId !== actor.agentId) throw FORBIDDEN("agent_mismatch");
    switch (ref.scopeType) {
      case "user":
        return { scopeType: "user", subjectUserId: actor.userId, subjectAgentId: null, namespaceId: 0 };
      case "user_agent": {
        if (actor.agentId === undefined) throw FORBIDDEN("agent_context_required");
        await this.requireActiveAgent(actor, actor.agentId);
        return {
          scopeType: "user_agent",
          subjectUserId: actor.userId,
          subjectAgentId: actor.agentId,
          namespaceId: 0,
        };
      }
      case "agent": {
        if (actor.agentId === undefined) throw FORBIDDEN("agent_context_required");
        await this.requireActiveAgent(actor, actor.agentId);
        return { scopeType: "agent", subjectUserId: null, subjectAgentId: actor.agentId, namespaceId: 0 };
      }
      case "namespace": {
        if (actor.namespaceId <= 0) throw FORBIDDEN("namespace_context_required");
        if (ref.namespaceId !== undefined && ref.namespaceId !== actor.namespaceId) {
          throw FORBIDDEN("namespace_mismatch");
        }
        return { scopeType: "namespace", subjectUserId: null, subjectAgentId: null, namespaceId: actor.namespaceId };
      }
    }
  }

  private async requireActiveAgent(actor: MemoryActor, agentId: number): Promise<void> {
    const directory = this.deps.agentDirectory;
    if (directory === undefined) throw FORBIDDEN("agent_directory_unavailable");
    const agent = await directory.get(actor.orgId, agentId);
    if (agent === undefined || agent.status !== "active") throw FORBIDDEN("agent_not_active");
  }

  private async requireOwnership(
    actor: MemoryActor,
    item: MemoryItem,
    requireActiveAgent: boolean,
  ): Promise<void> {
    switch (item.scopeType) {
      case "user":
        if (item.subjectUserId !== actor.userId) throw FORBIDDEN("subject_mismatch");
        return;
      case "user_agent":
        if (item.subjectUserId !== actor.userId || item.subjectAgentId !== actor.agentId) {
          throw FORBIDDEN("subject_mismatch");
        }
        if (requireActiveAgent) await this.requireActiveAgent(actor, item.subjectAgentId!);
        return;
      case "agent":
        if (item.subjectAgentId !== actor.agentId) throw FORBIDDEN("agent_mismatch");
        if (requireActiveAgent) await this.requireActiveAgent(actor, item.subjectAgentId!);
        return;
      case "namespace":
        if (item.namespaceId !== actor.namespaceId) throw FORBIDDEN("namespace_mismatch");
        return;
    }
  }

  private async append(
    trx: Trx,
    eventType: EventType,
    actor: MemoryActor,
    item: MemoryItem,
    version?: { contentHash: string; versionNo: number; status: string },
  ): Promise<void> {
    // forgotten is a tombstone: emit exactly its registered schema fields. The
    // written/corrected variants add the truthful version/hash/status snapshot.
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
      org_id: String(actor.orgId),
      namespace_id: String(actor.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload,
    };
    await this.outbox.append(trx, event);
  }
}
