import type { Id } from "@corekg/shared";
import type {
  BlockOutputSnapshot,
  Candidate,
  CandidatePayload,
  CandidateTarget,
  ExtractionBlock,
  ExtractionBlockStatus,
  ExtractionRun,
  ExtractionStatus,
} from "../domain/extraction.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Structural match for the model gateway's chat entry point. */
export interface ChatGateway {
  chat(input: {
    orgId: Id;
    scene: "extraction";
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    /** Internal profile id; the gateway falls back to the org primary when absent. */
    profileId?: Id;
  }): Promise<{ content: string }>;
}

export interface ExtractionGraph {
  id: Id;
  orgId: Id;
  namespaceId?: Id;
  ontologyId: Id;
  status: string;
}

/** Implemented by `semantic`; extraction never imports it. */
export interface GraphDirectory {
  find(orgId: Id, publicId: string): Promise<ExtractionGraph | undefined>;
  findById(id: Id): Promise<ExtractionGraph | undefined>;
  findByNamespace?(orgId: Id, namespaceId: Id): Promise<ExtractionGraph | undefined>;
  /** @deprecated use findByNamespace */
  findBySpace?(orgId: Id, namespaceId: Id): Promise<ExtractionGraph | undefined>;
}

export interface VocabularyProperty {
  name: string;
  type: string;
  required: boolean;
}

export interface VocabularyClass {
  id: Id;
  name: string;
  properties: VocabularyProperty[];
}

export interface VocabularyRelation {
  id: Id;
  name: string;
  subjectClassId: Id | null;
  objectClassId: Id | null;
}

export interface OntologyVocabulary {
  classes: VocabularyClass[];
  relations: VocabularyRelation[];
}

export interface OntologyReader {
  read(ontologyId: Id): Promise<OntologyVocabulary>;
}

/** Minimal profile shape extraction needs; structurally satisfied by model-gateway. */
export interface ExtractionModelProfile {
  id: Id;
  publicId: string;
  scene: string;
  status: string;
  model: string;
  version: number;
  providerId: Id;
}

export interface ExtractionModelProvider {
  publicId: string;
  name: string;
  type: string;
}

/**
 * Implemented by an adapter over the model-gateway repository; extraction
 * never imports model-gateway. Absent injection degrades to "unresolved".
 */
export interface ModelProfileDirectory {
  getProfile(orgId: Id, publicId: string): Promise<ExtractionModelProfile | undefined>;
  primaryProfile(orgId: Id, scene: "extraction"): Promise<ExtractionModelProfile | undefined>;
  getProviderById(orgId: Id, id: Id): Promise<ExtractionModelProvider | undefined>;
}

/**
 * Rechecked at consumption time, not enqueue time: a queued run must stop if
 * the namespace, plugin or source document lost access before the worker runs.
 * Throws `AppError` (403/409) on revocation.
 */
export interface ExtractionAccess {
  requireRunnable(input: { orgId: Id; namespaceId: Id; documentId: Id }): Promise<void>;
}

export interface PassageRecord {
  id: Id;
  publicId: string;
  content: string;
  tokenCount: number;
  pageStart: number | null;
  blockRefs: string[];
}

export interface VersionTarget {
  documentId: Id;
  documentPublicId: string;
  documentTitle: string;
  versionId: Id;
  versionPublicId: string;
  contentHash: string;
  effectiveOntologyVersionId: Id | null;
  effectiveOntologyPublicId: string | null;
  effectiveOntologyContentHash: string | null;
}

export interface NewCandidate {
  targetType: CandidateTarget;
  payload: CandidatePayload;
  payloadHash: string;
  confidence: number | null;
  evidenceIds: Id[];
}

export interface NewBlockInput {
  blockIndex: number;
  inputHash: string;
  passageIds: Id[];
  status: ExtractionBlockStatus;
}

export interface NewRunInput {
  orgId: Id;
  namespaceId: Id;
  graphId: Id;
  documentId: Id;
  documentVersionId: Id;
  pipelineVersion: string;
  promptVersion: string;
  createdBy?: Id;
  modelProfileId?: Id | null;
  effectiveOntologyVersionId?: Id | null;
  maxInputChars?: number;
  runSnapshot?: Record<string, unknown>;
  /** Planned blocks persisted in the same transaction as the run. */
  blocks?: NewBlockInput[];
  /** Explicit initial state (e.g. `succeeded`/`no_passages`); derived from blocks otherwise. */
  status?: ExtractionStatus;
  error?: string;
}

export interface RunPatch {
  status?: ExtractionStatus;
  blockTotal?: number;
  blockDone?: number;
  failedBlocks?: number[];
  failures?: unknown[];
  error?: string;
}

export interface BlockClaimInput {
  runId: Id;
  blockIndex: number;
  inputHash: string;
  attempt: number;
}

export interface BlockSettleInput extends BlockClaimInput {
  status: "succeeded" | "failed";
  error?: string;
  outputSnapshot: BlockOutputSnapshot;
  outputContentHash: string | null;
}

export type PrepareRetryResult =
  | { kind: "ok"; run: ExtractionRun; requeued: ExtractionBlock[] }
  | { kind: "not_retryable" }
  | { kind: "no_blocks" };

export interface ExtractionRepository {
  /** Idempotent on (version, pipeline, prompt, profile); `created` is false on replay. */
  createRun(input: NewRunInput): Promise<{ run: ExtractionRun; created: boolean }>;
  findRun(orgId: Id, publicId: string): Promise<ExtractionRun | undefined>;
  findRunById(id: Id): Promise<ExtractionRun | undefined>;
  listRuns(input: { orgId: Id; graphId: Id; limit: number }): Promise<ExtractionRun[]>;
  resolveVersionTargets(input: {
    orgId: Id;
    namespaceId: Id;
    graphId: Id;
    documentPublicIds: string[] | undefined;
    versionPublicIds: string[] | undefined;
  }): Promise<VersionTarget[]>;
  findVersionTarget(input: {
    orgId: Id;
    namespaceId: Id;
    graphId: Id;
    versionId: Id;
  }): Promise<VersionTarget | undefined>;
  passagesForVersion(versionId: Id): Promise<PassageRecord[]>;
  evidenceIdsForPassages(input: {
    orgId: Id;
    namespaceId: Id;
    passageIds: Id[];
  }): Promise<Map<Id, Id>>;
  updateRun(id: Id, patch: RunPatch): Promise<void>;
  listBlocks(runId: Id): Promise<ExtractionBlock[]>;
  /** Atomic queued→running claim matching input hash and attempt; false on replay/stale delivery. */
  claimBlock(input: BlockClaimInput): Promise<boolean>;
  /** Persists the block outcome and recomputes run aggregates under the run row lock. */
  settleBlock(input: BlockSettleInput): Promise<void>;
  /** Recomputes aggregates/output ref from block rows; concurrency-safe via run row lock. */
  refreshRun(runId: Id): Promise<ExtractionRun>;
  prepareRetry(runId: Id): Promise<PrepareRetryResult>;
  insertCandidates(run: ExtractionRun, candidates: NewCandidate[]): Promise<number>;
  listCandidates(runId: Id): Promise<Candidate[]>;
  findCandidateByPublicId(orgId: Id, publicId: string): Promise<Candidate | undefined>;
  listCandidatesForNamespace(input: {
    orgId: Id;
    namespaceId: Id;
    status: Candidate["status"] | undefined;
    targetType?: string | undefined;
    minConfidence?: number | undefined;
    maxConfidence?: number | undefined;
    limit: number;
  }): Promise<Candidate[]>;
  setCandidateStatus(id: Id, status: Candidate["status"]): Promise<void>;
}
