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

// ------------------------------------------------------------------ read side

/**
 * One readable scope identity plus the sensitivity levels visible for it.
 * Callers push the full permission predicate down as SQL this way: personal
 * scopes carry the routed namespace's levels, namespace scopes the per-source
 * namespace's levels (design §10.1/§10.3).
 */
export interface MemorySearchScope {
  scope: MemoryScopeIdentity;
  sensitivityLevels: SensitivityLevel[];
}

export interface SearchRecallInput {
  orgId: number;
  scopes: MemorySearchScope[];
  query: string;
  memoryTypes?: MemoryType[];
  limit: number;
}

export interface SearchListInput {
  orgId: number;
  scopes: MemorySearchScope[];
  memoryTypes?: MemoryType[];
  limit: number;
  offset: number;
}

/** Permission-pushed-down lexical search and access tracking over memory_items. */
export interface MemorySearchPort {
  recall(executor: Executor, input: SearchRecallInput): Promise<Array<{ item: MemoryItem; score: number }>>;
  list(executor: Executor, input: SearchListInput): Promise<MemoryItem[]>;
  /** Rejoins vector candidates against active, scoped, sensitivity-filtered rows. */
  fetchByIds(
    executor: Executor,
    input: { orgId: number; memoryIds: number[]; scopes: MemorySearchScope[] },
  ): Promise<MemoryItem[]>;
  /** Bumps last_accessed_at/access_count only; never updated_at, never events. */
  touch(executor: Executor, orgId: number, memoryIds: number[]): Promise<void>;
}

export interface MemoryVectorCandidate {
  memoryId: number;
  similarity: number;
}

/** Embedding-backed candidate source (Task 7 adapter). `null` means unavailable. */
export interface MemoryVectorRecallPort {
  candidates(input: { orgId: number; query: string; limit: number }): Promise<MemoryVectorCandidate[] | null>;
}

// ------------------------------------------------------------- embedding (Task 7)

/** Minimal model-gateway view needed by memory projections (design §10.3). */
export interface MemoryEmbeddingGateway {
  primaryProfile(orgId: number): Promise<{ id: number; dimensions: number } | undefined>;
  /** `profileId` targets a non-primary profile (explicit-profile rebuild); throws on failure. */
  embed(orgId: number, texts: string[], profileId?: number): Promise<number[][]>;
}

export interface VectorWriteOutcome {
  written: boolean;
  skipped: boolean;
  reason?: string;
}

export interface VectorRebuildOutcome {
  embedded: number;
  skipped: number;
  done: boolean;
  reason?: string;
}

/** Active current-version row that has no vector for the target profile yet. */
export interface MissingVectorRow {
  memoryId: number;
  memoryVersionId: number;
  content: string;
}

/** `memory_vectors` projection store; the table only exists when pgvector was available. */
export interface MemoryVectorRepository {
  /** pg_extension `vector` installed AND `memory_vectors` present in search_path. */
  vectorAvailable(executor?: Executor): Promise<boolean>;
  profileExists(input: { orgId: number; profileId: number }): Promise<boolean>;
  upsertVector(input: {
    memoryId: number;
    memoryVersionId: number;
    profileId: number;
    embedding: number[];
  }): Promise<void>;
  findMissingForProfile(input: { orgId: number; profileId: number; limit: number }): Promise<MissingVectorRow[]>;
  nearestForProfile(input: {
    orgId: number;
    profileId: number;
    embedding: number[];
    limit: number;
  }): Promise<MemoryVectorCandidate[]>;
}

/** Post-commit write hook; implementations must never be relied on to succeed. */
export interface MemoryEmbeddingIndexer {
  indexItem(input: { orgId: number; item: MemoryItem }): Promise<void>;
}

export interface MemoryRecallQuery {
  query: string;
  scopes?: MemoryScopeType[];
  /** Numeric agent id; personal agent scopes require it and an active agent. */
  agentId?: number;
  topK?: number;
}

export interface MemoryRecallOutcome {
  items: Array<{ item: MemoryItem; score: number }>;
  vectorUsed: boolean;
  degraded: string[];
}

/** Public read port (design §11.1 internal_memory calls this). */
export interface MemoryRecallPort {
  recall(actor: MemoryActor, input: MemoryRecallQuery): Promise<MemoryRecallOutcome>;
}

export interface MemoryListFilter {
  scopeType?: MemoryScopeType;
  memoryType?: MemoryType;
  limit: number;
  offset: number;
}

export interface MemoryExportFilter {
  scopeType?: MemoryScopeType;
  memoryType?: MemoryType;
}

export interface MemoryExportResult {
  exportedAt: string;
  items: MemoryItem[];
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

  // ---------------------------------------------------------------- compaction

  /**
   * Keyset page of active rows (id > afterId, id-ordered) so the sweep always
   * advances past non-actionable rows instead of re-reading a starving window.
   */
  listActiveForMaintenance(
    executor: Executor,
    input: { orgId?: number; afterId?: number; limit: number },
  ): Promise<MemoryItem[]>;
  /** Current version number of an item (max version_no, fallback 1); event metadata. */
  currentVersionNo(executor: Executor, memoryId: number): Promise<number>;
  /** Item and its active versions -> superseded, superseded_by_id=summaryId, valid_to=now. */
  supersede(trx: Trx, memoryId: number, summaryId: number, now: Date): Promise<void>;
  /** Decay rewrites scores/status in place; never touches versions. */
  decay(
    trx: Trx,
    input: { memoryId: number; importance: number; confidence: number; status: MemoryStatus; now: Date },
  ): Promise<void>;
}
