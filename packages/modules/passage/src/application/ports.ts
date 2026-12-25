import type { Transaction } from "kysely";
import type {
  Database,
  Db,
  NamespacePluginGate,
  ObjectStoragePort,
  OutboxWriter,
} from "@corekg/framework";
import type { ModelGatewayService } from "@corekg/model-gateway";
import type { ChunkDraft, PassageDraft } from "../domain/passage.js";

export type Trx = Transaction<Database>;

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
  writePassages(items: PassageEvidence[]): Promise<void>;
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
}

export interface PassageRepository {
  findVersionContext(versionId: number): Promise<PassageVersionContext | undefined>;
  /** True when pgvector and the chunk_vectors table are both present. */
  vectorsAvailable(): Promise<boolean>;
  /**
   * Replaces the target chunker version's chunks and upserts its passages in
   * one transaction. Passage ids survive a rerun because the upsert keys on the
   * section. Other chunker versions stay searchable until finalizeChunkerVersion.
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
    },
  ): Promise<{ passageIds: number[]; chunks: StoredChunk[] }>;
  /** Invalidates passages and drops chunks from every chunker version except target. */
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
}

export interface PassageServiceDeps {
  db: Db;
  storage: ObjectStoragePort;
  repository: PassageRepository;
  outbox: OutboxWriter;
  documents: DocumentIndexPort;
  gateway: ModelGatewayService;
  evidence: EvidenceWriter;
  /** Namespace plugin gate for the selected chunker strategy; defaults to allow-all. */
  gate?: NamespacePluginGate;
  /** Index-time chunk ACL resolver; defaults to space-visible with empty grants. */
  chunkAcl?: ChunkAclPort;
  /** Texts sent to the embedding gateway per request (default 16). */
  embedBatchSize?: number;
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
