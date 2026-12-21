import { z } from "zod";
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

export const graphImportPreviewSchema = z.object({
  text: z.string().trim().min(1).max(20_000),
});

export const graphImportItemSchema = z.object({
  subject: z.string().min(1).max(200),
  subject_class: z.string().min(1).max(64),
  relation: z.string().min(1).max(64),
  object: z.string().min(1).max(200),
  object_class: z.string().min(1).max(64),
});

export const graphImportBulkSchema = z.object({
  items: z.array(graphImportItemSchema).min(1).max(200),
});

export type GraphImportPreviewRequest = z.infer<typeof graphImportPreviewSchema>;
export type GraphImportItem = z.infer<typeof graphImportItemSchema>;
export type GraphImportBulkRequest = z.infer<typeof graphImportBulkSchema>;

export interface GraphImportPreviewItem extends GraphImportItem {
  status: "ready" | "duplicate" | "invalid";
  reason?: string;
}

export interface GraphImportPreviewResponse {
  items: GraphImportPreviewItem[];
  total: number;
}

export interface GraphImportBulkResponse {
  created: number;
  node_ids: string[];
}
