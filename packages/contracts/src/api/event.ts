import type { KnowledgeStatusDto } from "./entity.js";
import type { GraphEvidenceDto } from "./graph.js";
import type { SourceCandidateDto } from "./candidate.js";

/** `GET /v3/events` item; mirrors the semantic module's event serializer. */
export interface EventResponse {
  public_id: string;
  event_type: string;
  subject: string;
  occurred_at: string;
  recorded_at: string;
  properties: Record<string, unknown>;
  confidence: number | null;
  visibility: "space" | "restricted";
  status: KnowledgeStatusDto;
  version: number;
}

export interface EventListResponse {
  items: EventResponse[];
  nextCursor: string | null;
}

/** `GET /v3/events`; `namespace_id` is required, the rest narrow the window. */
export interface EventListQuery {
  namespace_id: string;
  subject_id?: string;
  from?: string;
  to?: string;
  /** Events with occurred_at <= as_of. */
  as_of?: string;
  include_deprecated?: boolean;
  /** Switch the list to the revision store (design §6.4). */
  revisions?: boolean;
  /** Cognition time axis; only meaningful with `revisions=true`. */
  recorded_as_of?: string;
  cursor?: string;
  limit?: number;
}

/** One immutable event revision; public ids only. */
export interface EventRevisionResponse {
  public_id: string;
  event_type: string;
  subject: string;
  occurred_at: string;
  properties: Record<string, unknown>;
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

export interface EventRevisionListResponse {
  items: EventRevisionResponse[];
  nextCursor: string | null;
}

/** `GET /v3/events/:id`; source_candidates maps back to extraction candidates. */
export interface EventDetailResponse {
  event: EventResponse;
  evidence: GraphEvidenceDto[];
  source_candidates: SourceCandidateDto[];
}

/** `PATCH /v3/events/:id`; version is the optimistic lock the client last saw. */
export interface EventUpdateRequest {
  namespace_id: string;
  version: number;
  event_type?: string;
  occurred_at?: string;
  properties?: Record<string, unknown>;
  visibility?: "space" | "restricted";
  confidence?: number;
  reason?: string;
}
