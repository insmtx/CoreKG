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
  status: "proposed" | "reviewing" | "verified" | "published" | "rejected" | "conflicted" | "deprecated";
}

export interface FactListResponse {
  items: FactResponse[];
  nextCursor: string | null;
}

/** `GET /v3/facts`; `space_id` is required, the rest narrow the window. */
export interface FactListQuery {
  namespace_id?: string;
  /** @deprecated use namespace_id */
  space_id: string;
  subject_id?: string;
  predicate?: string;
  as_of?: string;
  cursor?: string;
  limit?: number;
}
