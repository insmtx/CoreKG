import type { Id } from "@corekg/shared";

export type ExtractionStatus = "queued" | "running" | "succeeded" | "failed" | "budget_exceeded";
export type CandidateTarget = "entity" | "relation" | "fact" | "event";
export type CandidateStatus = "proposed" | "accepted" | "rejected" | "merged" | "conflicted";

export interface ExtractionRun {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  graphId: Id;
  documentId: Id;
  documentVersionId: Id;
  pipelineVersion: string;
  promptVersion: string;
  status: ExtractionStatus;
  blockTotal: number;
  blockDone: number;
  failedBlocks: number[];
  failures: unknown[];
  error: string;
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
