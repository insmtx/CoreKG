import type { Transaction } from "kysely";
import type { Database, Db, ObjectStoragePort, OutboxWriter } from "@corekg/framework";
import type { ModelGatewayService } from "@corekg/model-gateway";
import type { ChunkDraft, PassageDraft } from "../domain/passage.js";

export type Trx = Transaction<Database>;

/** Everything indexing needs to know about the version it is about to read. */
export interface PassageVersionContext {
  versionId: number;
  documentId: number;
  orgId: number;
  spaceId: number;
  versionNo: number;
  documentPublicId: string;
  versionPublicId: string;
  irUri: string;
  contentKind: "text" | "excel";
  parseStatus: string;
  versionStatus: "active" | "superseded" | "invalid";
  indexStatus: "pending" | "indexing" | "indexed" | "failed";
}

/** Resolves the document version a pipeline step runs against (wired by the composition root). */
export interface StepVersionLookup {
  versionForRun(runId: number): Promise<
    { versionId: number; orgId: number; spaceId: number } | undefined
  >;
}

/** Implemented by the document module; passage never writes document tables itself. */
export interface DocumentIndexPort {
  setIndexStatus(input: {
    versionId: number;
    status: "indexing" | "indexed" | "failed";
    error?: string;
  }): Promise<void>;
  switchCurrentVersion(input: {
    orgId: number;
    spaceId: number;
    actorId: number;
    documentId: number;
    versionId: number;
    embeddingProfileId: number | null;
  }): Promise<{ previousVersionId: number | null }>;
}

export interface PassageEvidence {
  orgId: number;
  spaceId: number;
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

export interface ReembedCandidate {
  chunkId: number;
  content: string;
}

export interface PassageRepository {
  findVersionContext(versionId: number): Promise<PassageVersionContext | undefined>;
  /** True when pgvector and the chunk_vectors table are both present. */
  vectorsAvailable(): Promise<boolean>;
  /**
   * Replaces the version's chunks and upserts its passages in one transaction.
   * Passage ids survive a rerun because the upsert keys on the section.
   */
  saveVersion(
    trx: Trx,
    input: {
      version: PassageVersionContext;
      passages: PassageDraft[];
      profileId: number | null;
      chunkStatus: "pending" | "lexical";
    },
  ): Promise<{ passageIds: number[]; chunks: StoredChunk[] }>;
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
  /** Active passage count, used for the passage.created payload on a late publish. */
  countPassages(versionId: number): Promise<number>;
  /** All non-invalid versions for a document, used when the document is deleted. */
  versionIdsForDocument(documentId: number): Promise<number[]>;
}

export interface PassageServiceDeps {
  db: Db;
  storage: ObjectStoragePort;
  repository: PassageRepository;
  outbox: OutboxWriter;
  documents: DocumentIndexPort;
  gateway: ModelGatewayService;
  evidence: EvidenceWriter;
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
