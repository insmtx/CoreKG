import type { Id } from "@corekg/shared";

export type ExtractionStatus = "queued" | "running" | "succeeded" | "failed" | "budget_exceeded";
export type CandidateTarget = "entity" | "relation" | "fact" | "event";
export type CandidateStatus = "proposed" | "accepted" | "rejected" | "merged" | "conflicted";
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
  class_id: Id;
  name: string;
  properties: Record<string, unknown>;
}

export interface RelationPayload {
  type_id: Id;
  subject_name: string;
  object_name: string;
  subject_tag_id: Id | null;
  object_tag_id: Id | null;
  properties: Record<string, unknown>;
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
}

export interface EventPayload {
  subject_name: string;
  subject_tag_id: Id | null;
  event_type: string;
  occurred_at: string;
  properties: Record<string, unknown>;
}

export type CandidatePayload = EntityPayload | RelationPayload | FactPayload | EventPayload;

export interface Candidate {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  runId: Id;
  targetType: CandidateTarget;
  payload: CandidatePayload;
  confidence: number | null;
  evidenceIds: Id[];
  status: CandidateStatus;
}
