import type { CandidateValidationError } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import type {
  BlockOutputSnapshot,
  Candidate,
  CandidateEvidence,
  CandidateLinkKind,
  CandidatePayload,
  CandidatePublication,
  CandidateTarget,
  CandidateView,
  ExtractionBlock,
  ExtractionBlockStatus,
  ExtractionRun,
  ExtractionStatus,
  SourceCandidateView,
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
  validationErrors: CandidateValidationError[];
  effectiveOntologyVersionId: Id | null;
}

/** Outcome of semantic validation; payload may gain canonical logical keys. */
export interface CandidateValidationOutcome {
  payload: CandidatePayload;
  errors: CandidateValidationError[];
  effectiveOntologyVersionId: Id | null;
}

/**
 * Implemented by `semantic` (candidate-validation.ts); extraction never
 * imports it. Absent injection degrades to parse-only candidates.
 */
export interface CandidateValidator {
  validate(input: {
    orgId: Id;
    namespaceId: Id;
    graphId: Id;
    targetType: CandidateTarget;
    payload: CandidatePayload;
  }): Promise<CandidateValidationOutcome>;
}

export interface CandidateEditInput {
  orgId: Id;
  namespaceId: Id;
  candidateId: Id;
  payload: CandidatePayload;
  /** Optimistic-lock token; must equal the stored version. */
  version: number;
  reason?: string;
  editedBy: Id;
  validation: CandidateValidationOutcome;
  evidenceIds: Id[];
}

export interface CandidateListFilter {
  orgId: Id;
  namespaceId: Id;
  status?: Candidate["status"];
  targetType?: CandidateTarget;
  hasValidationErrors?: boolean;
  minConfidence?: number;
  maxConfidence?: number;
  /** Numeric id cursor, ascending. */
  cursor?: Id;
  limit: number;
}

export interface CandidateRunListFilter {
  status?: Candidate["status"];
  targetType?: CandidateTarget;
  hasValidationErrors?: boolean;
  cursor?: Id;
  limit: number;
}

export interface PublicationRecordInput {
  candidateId: Id;
  targetType: CandidateTarget;
  targetId: Id;
  targetPublicId: string;
  linkKind: CandidateLinkKind;
  publishRecordId: Id | null;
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
  listRuns(input: {
    orgId: Id;
    graphId: Id;
    cursor?: Id;
    limit: number;
  }): Promise<{ items: ExtractionRun[]; nextCursor: string | null }>;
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
  listCandidatesPage(
    runId: Id,
    filter: CandidateRunListFilter,
  ): Promise<{ items: Candidate[]; nextCursor: string | null }>;
  findCandidateByPublicId(orgId: Id, publicId: string): Promise<Candidate | undefined>;
  /** Detail view with attached evidence content; publications load separately. */
  findCandidateView(orgId: Id, publicId: string): Promise<CandidateView | undefined>;
  listCandidatesForNamespace(
    filter: CandidateListFilter,
  ): Promise<{ items: Candidate[]; nextCursor: string | null }>;
  setCandidateStatus(id: Id, status: Candidate["status"]): Promise<void>;
  setValidationErrors(id: Id, errors: CandidateValidationError[]): Promise<void>;
  /**
   * Optimistic-locked payload edit: appends `candidate_edits`, bumps version,
   * clears validation errors and recomputes evidence/Eov. Throws AppError on
   * not-found / not-editable / version / payload conflicts.
   */
  editCandidate(input: CandidateEditInput): Promise<Candidate>;
  /** Append-only; duplicates (candidate, target, link kind) are ignored. */
  recordPublications(records: PublicationRecordInput[]): Promise<void>;
  listPublications(candidateId: Id): Promise<CandidatePublication[]>;
  listSourceCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: CandidateTarget;
    targetPublicId: string;
  }): Promise<SourceCandidateView[]>;
  evidenceByIds(orgId: Id, namespaceId: Id, ids: Id[]): Promise<Map<Id, CandidateEvidence>>;
}
