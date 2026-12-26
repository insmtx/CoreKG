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
  status: string;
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
  cursor?: string;
  limit?: number;
}
