import type { Transaction } from "kysely";
import type { Database, Db } from "@corekg/framework";
import type { DataClass, MemoryItem, MemoryScopeType, MemoryStatus, MemoryType } from "../domain/memory.js";
import type { SensitivityLevel } from "@corekg/permission";

export type Trx = Transaction<Database>;
/** Reads run on either the plain pool or an open transaction. */
export type Executor = Db | Trx;

/** Authenticated caller as resolved by the routes (org member + routed namespace). */
export interface MemoryActor {
  orgId: number;
  namespaceId: number;
  userId: number;
  apiKeyId?: number;
  agentId?: number;
  sysRole?: string;
  /** Public id of the routed namespace; catalog memory_space assets key on it. */
  namespacePublicId?: string;
}

/** Scope request; subject fields must match the actor (design §10.1 derives them from it). */
export interface MemoryScopeRef {
  scopeType: MemoryScopeType;
  userId?: number;
  agentId?: number;
  namespaceId?: number;
}

/** Validated subject columns for one memory row (personal scopes: namespace_id 0). */
export interface MemoryScopeIdentity {
  scopeType: MemoryScopeType;
  subjectUserId: number | null;
  subjectAgentId: number | null;
  namespaceId: number;
}

export interface WriteMemoryInput {
  scope: MemoryScopeRef;
  memoryType: MemoryType;
  content: string;
  structured?: Record<string, unknown>;
  importance?: number;
  confidence?: number;
  sensitivity?: SensitivityLevel;
  provenance?: Record<string, unknown>;
}

export interface CorrectMemoryInput {
  content?: string;
  structured?: Record<string, unknown>;
  importance?: number;
  confidence?: number;
  sensitivity?: SensitivityLevel;
}

export type MemoryWriteResult =
  | { skipped: "low_confidence" }
  | { deduplicated: true; item: MemoryItem }
  | { deduplicated: false; conflict: boolean; item: MemoryItem; versionNo: number };

/** Namespace ACL check injected by the caller; fail closed when absent (design §10.1). */
export interface MemoryNamespaceAccess {
  require(input: { actor: MemoryActor; action: "read" | "write" }): Promise<boolean>;
}

export interface ConflictQuery {
  orgId: number;
  scope: MemoryScopeIdentity;
  memoryType: MemoryType;
  content: string;
}

/**
 * Finds an active same-scope same-type item whose content conflicts with the
 * input. Default implementation is the repository's pg_trgm fallback
 * (similarity >= 0.75); an adapter returning the nearest active item with
 * cosine >= 0.92 is injected once embedding profiles are wired (Task 6).
 */
export interface MemoryConflictPort {
  findSimilarConflict(executor: Executor, input: ConflictQuery): Promise<MemoryItem | null>;
}

export interface NewMemoryItem {
  publicId: string;
  orgId: number;
  scope: MemoryScopeIdentity;
  memoryType: MemoryType;
  content: string;
  structured: Record<string, unknown>;
  contentHash: string;
  importance: number;
  confidence: number;
  sensitivity: SensitivityLevel;
  provenance: Record<string, unknown>;
  validFrom: Date;
  expiresAt: Date | null;
  retentionClass: DataClass;
  createdBy: number;
}

export interface NewMemoryVersion {
  publicId: string;
  content: string;
  structured: Record<string, unknown>;
  contentHash: string;
  importance: number;
  confidence: number;
  sensitivity: SensitivityLevel;
  provenance: Record<string, unknown>;
  createdBy: number;
}

/** Current-view columns refreshed when a new version is appended. */
export interface CurrentMemoryPatch {
  content: string;
  structured: Record<string, unknown>;
  contentHash: string;
  importance: number;
  confidence: number;
  sensitivity: SensitivityLevel;
}

export interface ListMemoryInput {
  orgId: number;
  /** Readable scope identities; callers push namespace/sensitivity permissions down here. */
  scopes: MemoryScopeIdentity[];
  statuses?: MemoryStatus[];
  memoryTypes?: MemoryType[];
  sensitivityLevels?: SensitivityLevel[];
  limit: number;
  offset: number;
}

export interface RecallMemoryInput {
  orgId: number;
  scopes: MemoryScopeIdentity[];
  query: string;
  memoryTypes?: MemoryType[];
  sensitivityLevels?: SensitivityLevel[];
  limit: number;
}

export interface MemoryRepository extends MemoryConflictPort {
  /** Transaction-scoped serialization of same org+scope+hash writes. */
  lockWrite(trx: Trx, input: { orgId: number; scope: MemoryScopeIdentity; contentHash: string }): Promise<void>;
  findActiveByHash(
    executor: Executor,
    input: { orgId: number; scope: MemoryScopeIdentity; contentHash: string },
  ): Promise<MemoryItem | null>;
  /** Inserts the item plus its version 1 and links current_version_id. */
  create(trx: Trx, item: NewMemoryItem, version: NewMemoryVersion): Promise<MemoryItem>;
  /** Locks the item row, supersedes active versions, appends max+1, refreshes current view. */
  appendVersion(
    trx: Trx,
    input: { memoryId: number; version: NewMemoryVersion; current: CurrentMemoryPatch; validFrom: Date | null },
  ): Promise<{ item: MemoryItem; versionNo: number }>;
  findByPublicId(executor: Executor, orgId: number, publicId: string): Promise<MemoryItem | null>;
  list(executor: Executor, input: ListMemoryInput): Promise<MemoryItem[]>;
  recall(executor: Executor, input: RecallMemoryInput): Promise<Array<{ item: MemoryItem; score: number }>>;
  /** status -> forgotten, drops memory_vectors rows when the table exists; versions kept. */
  forget(trx: Trx, memoryId: number): Promise<void>;
  archive(trx: Trx, memoryId: number): Promise<void>;
  listExpirable(executor: Executor, now: Date, limit: number): Promise<MemoryItem[]>;
}
