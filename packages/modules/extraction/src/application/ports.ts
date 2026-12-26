import type { Id } from "@corekg/shared";
import type {
  Candidate,
  CandidatePayload,
  CandidateTarget,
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
  versionId: Id;
  versionPublicId: string;
}

export interface NewCandidate {
  targetType: CandidateTarget;
  payload: CandidatePayload;
  payloadHash: string;
  confidence: number | null;
  evidenceIds: Id[];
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
}

export interface RunPatch {
  status?: ExtractionStatus;
  blockTotal?: number;
  blockDone?: number;
  failedBlocks?: number[];
  failures?: unknown[];
  error?: string;
}

export interface ExtractionRepository {
  /** Idempotent on (version, pipeline, prompt); `created` is false on replay. */
  createRun(input: NewRunInput): Promise<{ run: ExtractionRun; created: boolean }>;
  findRun(orgId: Id, publicId: string): Promise<ExtractionRun | undefined>;
  findRunById(id: Id): Promise<ExtractionRun | undefined>;
  listRuns(input: { orgId: Id; graphId: Id; limit: number }): Promise<ExtractionRun[]>;
  resolveVersionTargets(input: {
    orgId: Id;
    namespaceId: Id;
    documentPublicIds: string[] | undefined;
  }): Promise<VersionTarget[]>;
  findVersionTarget(input: {
    orgId: Id;
    namespaceId: Id;
    versionId: Id;
  }): Promise<VersionTarget | undefined>;
  passagesForVersion(versionId: Id): Promise<PassageRecord[]>;
  evidenceIdsForPassages(input: {
    orgId: Id;
    namespaceId: Id;
    passageIds: Id[];
  }): Promise<Map<Id, Id>>;
  updateRun(id: Id, patch: RunPatch): Promise<void>;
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
