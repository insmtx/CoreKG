import type { Id } from "@corekg/shared";

/**
 * Wire shapes mirrored from contracts (candidateValidationErrorSchema /
 * evidenceSpanSchema); domain may not import contracts, and the application
 * layer parses/produces the authoritative contract types against these.
 */
export interface CandidateValidationError {
  code: string;
  field?: string | undefined;
  message?: string | undefined;
  rule_id?: number | undefined;
  rule_kind?: string | undefined;
  object_type?: CandidateTarget | undefined;
}

export interface EvidenceSpan {
  document_version_id: string;
  passage_public_id: string;
  passage_content_hash: string;
  quote: string;
  start_offset: number;
  end_offset: number;
}

export type ExtractionStatus = "queued" | "running" | "succeeded" | "failed" | "budget_exceeded";
export type CandidateTarget = "entity" | "relation" | "fact" | "event";
export type CandidateStatus = "proposed" | "under_review" | "conflicted" | "published" | "rejected";
/** How a candidate maps to a formal graph object (Task 2.4 ruling 7/8). */
export type CandidateLinkKind = "created" | "merged_into" | "split_into" | "updated";
export type ExtractionBlockStatus = "queued" | "running" | "succeeded" | "failed" | "skipped_budget";

/** Persisted actual model output for one block; raw text never crosses the API. */
export interface BlockOutputSnapshot {
  schema_version: 1;
  raw_response: string;
  parsed: {
    candidates: Array<{
      target_type: CandidateTarget;
      payload: CandidatePayload;
      confidence: number | null;
      payload_hash: string;
    }>;
    failures: string[];
  };
  failures: string[];
  error?: string;
}

export interface ExtractionBlock {
  id: Id;
  runId: Id;
  blockIndex: number;
  inputHash: string;
  passageIds: Id[];
  status: ExtractionBlockStatus;
  attempt: number;
  error: string;
  outputSnapshot: BlockOutputSnapshot | null;
  outputContentHash: string | null;
}

export interface OutputSnapshotRef {
  schema_version: 1;
  storage: "block_rows";
  content_hash: string;
  blocks: Array<{
    block_index: number;
    input_hash: string;
    status: ExtractionBlockStatus;
    output_content_hash: string | null;
  }>;
}

export interface ExtractionRun {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  graphId: Id;
  documentId: Id;
  documentPublicId: string;
  documentVersionId: Id;
  documentVersionPublicId: string;
  documentTitle: string;
  pipelineVersion: string;
  promptVersion: string;
  modelProfileId: Id | null;
  modelProfilePublicId: string | null;
  effectiveOntologyVersionId: Id | null;
  effectiveOntologyPublicId: string | null;
  status: ExtractionStatus;
  blockTotal: number;
  blockDone: number;
  failedBlocks: number[];
  failures: unknown[];
  error: string;
  maxInputChars: number;
  retryCount: number;
  /** Reproducible input snapshot; legacy runs keep `{}`. */
  runSnapshot: Record<string, unknown>;
  outputSnapshotRef: OutputSnapshotRef | null;
  blocks: ExtractionBlock[];
  createdAt: Date;
  updatedAt: Date;
}

export interface EntityPayload {
  /** Canonical class key when resolved through the bound EOV, else the raw name. */
  class: string;
  class_id: Id | null;
  name: string;
  properties: Record<string, unknown>;
  evidence_spans?: EvidenceSpan[];
}

export interface RelationPayload {
  /** Canonical relation key when resolved through the bound EOV, else the raw name. */
  type: string;
  type_id: Id | null;
  subject_name: string;
  object_name: string;
  subject_tag_id: Id | null;
  object_tag_id: Id | null;
  properties: Record<string, unknown>;
  evidence_spans?: EvidenceSpan[];
}

export type FactCandidateValue =
  | { type: "string"; value: string }
  | { type: "number"; value: number }
  | { type: "time"; value: string }
  | { type: "bool"; value: boolean };

export interface FactPayload {
  subject_name: string;
  subject_tag_id: Id | null;
  predicate: string;
  value: FactCandidateValue;
  valid_from?: string;
  valid_to?: string | null;
  evidence_spans?: EvidenceSpan[];
}

export interface EventPayload {
  subject_name: string;
  subject_tag_id: Id | null;
  event_type: string;
  occurred_at: string;
  properties: Record<string, unknown>;
  evidence_spans?: EvidenceSpan[];
}

export type CandidatePayload = EntityPayload | RelationPayload | FactPayload | EventPayload;

export interface Candidate {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  runId: Id;
  runPublicId: string;
  targetType: CandidateTarget;
  payload: CandidatePayload;
  confidence: number | null;
  evidenceIds: Id[];
  status: CandidateStatus;
  version: number;
  validationErrors: CandidateValidationError[];
  editedBy: Id | null;
  editedByPublicId: string | null;
  editedAt: Date | null;
  effectiveOntologyVersionId: Id | null;
  effectiveOntologyPublicId: string | null;
  /** extraction_runs.created_by; drives self-review separation in curation. */
  createdBy: Id | null;
}

/** Evidence content attached to a candidate, same shape as the review response. */
export interface CandidateEvidence {
  publicId: string;
  content: string;
  page: number | null;
  documentId: string | null;
}

export interface CandidateView extends Candidate {
  evidence: CandidateEvidence[];
}

/** Forward mapping candidate -> formal graph object (append-only). */
export interface CandidatePublication {
  targetType: CandidateTarget;
  targetId: Id;
  targetPublicId: string;
  linkKind: CandidateLinkKind;
  publishRecordId: Id | null;
  publishRecordPublicId: string | null;
  createdAt: Date;
}

/** Reverse mapping item: graph object -> source candidates. */
export interface SourceCandidateView {
  candidatePublicId: string;
  runPublicId: string;
  targetType: CandidateTarget;
  targetPublicId: string;
  linkKind: CandidateLinkKind;
  publishRecordPublicId: string | null;
  createdAt: Date;
}
