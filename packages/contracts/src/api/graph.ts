import type { EntityResponse, KnowledgeStatusDto } from "./entity.js";

export type GraphDirection = "out" | "in" | "both";

/** Bounded traversal from one published node inside one graph. */
export interface GraphQueryRequest {
  /** Public id of the start node. */
  start: string;
  depth?: number;
  direction?: GraphDirection;
  edge_type_id?: number | null;
  as_of?: string;
  limit?: number;
}

/** Relation as it crosses the graph API; ids are public. */
export interface GraphRelationDto {
  public_id: string;
  type_id: number;
  type: string;
  subject: string;
  object: string;
  properties: Record<string, unknown>;
  valid_from: string;
  valid_to: string | null;
  visibility: "space" | "restricted";
  status: KnowledgeStatusDto;
  version: number;
}

export interface GraphQueryResponse {
  nodes: EntityResponse[];
  edges: GraphRelationDto[];
}
