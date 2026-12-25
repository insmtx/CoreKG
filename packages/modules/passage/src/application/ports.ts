import type { Transaction } from "kysely";
import type {
  Database,
  Db,
  ExternalOperationContext,
  ExternalOperationExecuteOptions,
  ObjectStoragePort,
  OutboxWriter,
} from "@corekg/framework";
import type { ModelGatewayService } from "@corekg/model-gateway";
import type { ChunkDraft, PassageDraft } from "../domain/passage.js";

export type Trx = Transaction<Database>;

export interface ExternalOperationRunner {
  execute<T>(
    input: ExternalOperationContext,
    action: () => Promise<T>,
    options?: ExternalOperationExecuteOptions,
  ): Promise<T>;
}

/** Everything indexing needs to know about the version it is about to read. */
export interface PassageVersionContext {
  versionId: number;
  documentId: number;
  orgId: number;
  namespaceId: number;
  versionNo: number;
  documentPublicId: string;
  versionPublicId: string;
  irUri: string;
  contentKind: "text" | "excel";
  parseStatus: string;
  versionStatus: "active" | "superseded" | "invalid";
  indexStatus: "pending" | "indexing" | "indexed" | "failed";
  /** Run whose publish made this version current; staged rebuilds of it are refused. */
  publishedRunId?: number | null;
}

/** Implemented by the document module; passage never writes document tables itself. */
export interface DocumentIndexPort {
  setIndexStatus(input: {
    versionId: number;
    status: "indexing" | "indexed" | "failed";
    error?: string;
  }): Promise<void>;
  /** Optional index metrics hook (chunk count + elapsed milliseconds). */
  recordIndexStats?(input: {
    versionId: number;
    chunkCount: number;
    durationMs: number;
  }): Promise<void>;
  /**
   * Fenced pipeline publish: marks the version indexed and points
   * published_run_id at the run, inside the publish transaction.
   */
  markPublishedInTransaction(
    trx: Trx,
    input: { versionId: number; runId: number },
  ): Promise<void>;
  switchCurrentVersion(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    documentId: number;
    versionId: number;
    embeddingProfileId: number | null;
    allowSuperseded?: boolean;
    audit?: {
      action: string;
      reason?: string;
      after?: Record<string, unknown>;
    };
    /**
     * Runs inside the switch transaction before the switchable check; the
     * fenced publish validates run/generation and activates passages here.
     */
    beforeSwitch?: (trx: Trx) => Promise<void>;
    /** Runs inside the switch transaction, e.g. invalidating the previous version. */
    onSwitched?: (
      trx: Trx,
      result: { previousVersionId: number | null },
    ) => Promise<void>;
  }): Promise<{ previousVersionId: number | null }>;
}

export interface PassageEvidence {
  orgId: number;
  namespaceId: number;
  documentId: number;
  documentVersionId: number;
  passageId: number;
  blockId: string;
  page: number | null;
  bbox: unknown;
  content: string;
}

/** Implemented by the evidence module. Locator-idempotent. */
export interface EvidenceWriter {
  writePassages(items: PassageEvidence[], trx?: Trx): Promise<void>;
  /**
   * Invalidates the version's previous document_passage evidence so a
   * republish leaves only the new run's evidence active.
   */
  invalidateVersionPassages(
    trx: Trx,
    input: { namespaceId: number; documentVersionId: number },
  ): Promise<number>;
}

export interface StoredChunk {
  chunkId: number;
  passageId: number;
  content: string;
}

export interface ChunkAcl {
  visibility: "space" | "restricted";
  aclRead: number[];
  aclDeptRead: number[];
  aclOrg: boolean;
  aclTruncated: boolean;
}

/** Resolves the index-time ACL columns written onto every chunk of a version. */
export interface ChunkAclPort {
  resolve(input: {
    orgId: number;
    namespaceId: number;
    documentId: number;
  }): Promise<ChunkAcl>;
}

export const DEFAULT_CHUNK_ACL: ChunkAcl = {
  visibility: "space",
  aclRead: [],
  aclDeptRead: [],
  aclOrg: false,
  aclTruncated: false,
};

export interface ReembedCandidate {
  chunkId: number;
  content: string;
  namespaceId: number;
}

/** Locked document_versions row read inside the publish transaction. */
export interface PublishVersionLock {
  generation: number;
  publishedRunId: number | null;
  contentKind: "text" | "excel";
  parseStatus: string;
  versionStatus: string;
}

/** Fence fields of a pipeline run read inside the publish transaction. */
export interface PublishRunFence {
  status: string;
  fenceToken: number;
  documentVersionId: number;
}

/** Activated passage fields needed to write evidence at publish time. */
export interface RunPassageEvidenceInput {
  passageId: number;
  content: string;
  blockId: string;
  page: number | null;
}

export interface PassageRepository {
  findVersionContext(versionId: number): Promise<PassageVersionContext | undefined>;
  /** True when pgvector and the chunk_vectors table are both present. */
  vectorsAvailable(): Promise<boolean>;
  /**
   * Replaces this run's chunks and upserts its passages in one transaction.
   * Passage ids survive a rerun because the upsert keys on the section.
   * Cleanup is scoped to `runId` (NULL = direct builds) so other runs'
   * staged products survive; `status` defaults to active for direct builds.
   * Direct builds keep other chunker versions searchable until
   * finalizeChunkerVersion.
   */
  saveVersion(
    trx: Trx,
    input: {
      version: PassageVersionContext;
      passages: PassageDraft[];
      chunkerVersion: string;
      profileId: number | null;
      chunkStatus: "pending" | "lexical";
      chunkAcl?: ChunkAcl;
      runId?: number | null;
      status?: "active" | "staged";
    },
  ): Promise<{ passageIds: number[]; chunks: StoredChunk[] }>;
  /** Makes a direct build the sole active set: invalidates old chunkers/runs and drops stale chunks. */
  finalizeChunkerVersion(
    trx: Trx,
    versionId: number,
    chunkerVersion: string,
  ): Promise<void>;
  setChunkStatuses(trx: Trx, chunkIds: number[], status: "embedded" | "failed"): Promise<void>;
  upsertVectors(
    items: Array<{ chunkId: number; profileId: number; embedding: number[] }>,
  ): Promise<void>;
  findReembedCandidates(input: {
    orgId: number;
    profileId: number;
    limit: number;
  }): Promise<ReembedCandidate[]>;
  markReembedded(input: {
    chunkId: number;
    profileId: number;
    embedding: number[];
  }): Promise<void>;
  markChunkFailed(chunkId: number): Promise<void>;
  invalidateVersion(trx: Trx, versionId: number): Promise<number>;
  /** Current active text versions whose active passages use a non-target chunker version. */
  findStaleChunkerVersions(input: {
    targetChunkerVersion: string;
    orgId?: number;
    namespaceId?: number;
    limit: number;
    afterVersionId?: number;
  }): Promise<{ versionIds: number[]; nextCursor: number | null }>;
  chunkerStatus(input: {
    targetChunkerVersion: string;
    orgId?: number;
    namespaceId?: number;
  }): Promise<{
    totalVersions: number;
    staleVersions: number;
    byChunkerVersion: Array<{ chunkerVersion: string; versions: number }>;
  }>;
  /** All non-invalid versions for a document, used when the document is deleted. */
  versionIdsForDocument(documentId: number): Promise<number[]>;
  countPassages(versionId: number): Promise<number>;
  /**
   * Publishable passages of one run: staged before publish, active after.
   * NULL runId counts direct (non-pipeline) builds.
   */
  countRunPassages(versionId: number, runId: number | null): Promise<number>;
  /**
   * Activates this run's staged passages and invalidates every other run's
   * (and direct NULL-run) passages/chunks/vectors of the same version.
   */
  activateRunPassages(trx: Trx, input: { versionId: number; runId: number }): Promise<void>;
  /** SELECT ... FOR UPDATE on document_versions for the publish fence check. */
  lockVersionForPublish(trx: Trx, versionId: number): Promise<PublishVersionLock | undefined>;
  findRunForPublish(trx: Trx, runId: number): Promise<PublishRunFence | undefined>;
  findRunPassagesForEvidence(
    trx: Trx,
    input: { versionId: number; runId: number },
  ): Promise<RunPassageEvidenceInput[]>;
}

export interface PassageServiceDeps {
  db: Db;
  storage: ObjectStoragePort;
  repository: PassageRepository;
  outbox: OutboxWriter;
  documents: DocumentIndexPort;
  gateway: ModelGatewayService;
  evidence: EvidenceWriter;
  /** Index-time chunk ACL resolver; defaults to space-visible with empty grants. */
  chunkAcl?: ChunkAclPort;
  /** Texts sent to the embedding gateway per request (default 16). */
  embedBatchSize?: number;
  externalOperations?: ExternalOperationRunner;
  now?: () => Date;
}

export interface BuildResult {
  passageCount: number;
  chunkCount: number;
  embeddedCount: number;
  failedCount: number;
  profileId: number | null;
}

export type { ChunkDraft, PassageDraft };
