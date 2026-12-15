export type KnowledgeStatusDto =
  | "proposed"
  | "reviewing"
  | "verified"
  | "published"
  | "rejected"
  | "conflicted"
  | "deprecated";

export interface EntityResponse {
  public_id: string;
  class: string;
  name: string;
  properties: Record<string, unknown>;
  visibility: "space" | "restricted";
  status: KnowledgeStatusDto;
  confidence: number | null;
  merged_into: string | null;
  version: number;
}

export interface EntityListResponse {
  items: EntityResponse[];
  nextCursor: string | null;
}

export interface EntityListQuery {
  namespace_id?: string;
  /** @deprecated use namespace_id */
  space_id: string;
  q?: string;
  cursor?: string;
  limit?: number;
}
