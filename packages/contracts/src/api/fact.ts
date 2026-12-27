import type { KnowledgeStatusDto } from "./entity.js";
import type { GraphEvidenceDto } from "./graph.js";
import type { SourceCandidateDto } from "./candidate.js";

/** A fact value keeps its type tag; `time` is an ISO-8601 string on the wire. */
export interface FactValueDto {
  type: "string" | "number" | "time" | "bool";
  value: unknown;
}

export interface FactResponse {
  public_id: string;
  subject: string;
  predicate: string;
  value: FactValueDto;
  valid_from: string;
  valid_to: string | null;
  recorded_at: string;
  visibility: "space" | "restricted";
  status: KnowledgeStatusDto;
  version: number;
  confidence: number | null;
}

export interface FactListResponse {
  items: FactResponse[];
  nextCursor: string | null;
}

/** `GET /v3/facts`; `namespace_id` is required, the rest narrow the window. */
export interface FactListQuery {
  namespace_id: string;
  subject_id?: string;
  predicate?: string;
  as_of?: string;
  /** Include deprecated/conflicted rows; default current published only. */
  include_deprecated?: boolean;
  /** Switch the list to the revision store (design §6.4). */
  revisions?: boolean;
  /** Cognition time axis; only meaningful with `revisions=true`. */
  recorded_as_of?: string;
  cursor?: string;
  limit?: number;
}

/** One immutable revision; `changed_by` is a public user id, never a bigint. */
export interface FactRevisionResponse {
  public_id: string;
  subject: string;
  predicate: string;
  value: FactValueDto;
  valid_from: string;
  valid_to: string | null;
  visibility: "space" | "restricted";
  status: KnowledgeStatusDto;
  confidence: number | null;
  version: number;
  change_kind: "publish" | "update" | "deprecate" | "restore" | "conflict_mark";
  changed_by: string | null;
  reason: string;
  recorded_at: string;
  superseded_at: string | null;
}

export interface FactRevisionListResponse {
  items: FactRevisionResponse[];
  nextCursor: string | null;
}

/** `GET /v3/facts/:id`; source_candidates maps back to extraction candidates. */
export interface FactDetailResponse {
  fact: FactResponse;
  evidence: GraphEvidenceDto[];
  source_candidates: SourceCandidateDto[];
}

/** `PATCH /v3/facts/:id`; version is the optimistic lock the client last saw. */
export interface FactUpdateRequest {
  namespace_id: string;
  version: number;
  value?: FactValueDto;
  valid_from?: string;
  valid_to?: string | null;
  visibility?: "space" | "restricted";
  confidence?: number;
  reason?: string;
}

/** `POST /v3/facts/:id/deprecate` and `/v3/events/:id/deprecate`. */
export interface KnowledgeDeprecateRequest {
  namespace_id: string;
  reason: string;
  version?: number;
}

export interface FactConflictResponse {
  subject: string;
  predicate: string;
  overlap_from: string;
  overlap_to: string | null;
  existing: FactResponse;
  conflicting: FactResponse;
}
