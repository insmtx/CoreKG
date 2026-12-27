import { z } from "zod";
import type { EntityAliasResponse, EntityResponse, KnowledgeStatusDto } from "./entity.js";
import type { EventRevisionResponse } from "./event.js";
import type { FactConflictResponse, FactRevisionResponse } from "./fact.js";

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

/** Evidence anchored to a knowledge object; every id on the wire is public. */
export interface GraphEvidenceDto {
  public_id: string;
  content: string;
  page: number | null;
  /** Public id of the anchor document; graph evidence inner-joins documents, so never null there. */
  document_id: string | null;
  /** Public id of the anchor passage, null when absent. */
  passage_id: string | null;
  target_type: "entity" | "relation" | "fact" | "event";
  target_public_id: string;
}

/** `GET /v3/graphs/:id/nodes` query; tag_ids is any-of class filtering. */
export interface GraphNodeListQuery {
  q?: string;
  tag_ids?: number[];
  /**
   * Only nodes created at or before this instant. Entities have no revision
   * history yet, so this filters created_at, not historical existence.
   */
  as_of?: string;
  cursor?: string;
  limit?: number;
}

/** Node detail with knowledge summaries; facts/events honor both time axes. */
export interface GraphNodeDetailResponse extends EntityResponse {
  tag_id: number;
  outgoing: GraphRelationDto[];
  incoming: GraphRelationDto[];
  evidence: GraphEvidenceDto[];
  facts: FactRevisionResponse[];
  events: EventRevisionResponse[];
  aliases: EntityAliasResponse[];
}

/** Timeline of one node; relations are current-only (design §6.5 limitation). */
export interface NodeTimelineResponse {
  facts: FactRevisionResponse[];
  events: EventRevisionResponse[];
  outgoing: GraphRelationDto[];
  incoming: GraphRelationDto[];
}

/** One processing record from publish_records, public ids only. */
export interface PublishRecordDto {
  target_type: "entity" | "relation" | "fact" | "event";
  target_public_id: string;
  version: number;
  action: string;
  changed_by: string | null;
  reason: string;
  created_at: string;
}

export interface RelationConflictPairDto {
  a: GraphRelationDto;
  b: GraphRelationDto;
}

/** `GET /v3/graphs/:id/conflicts`; conflicts are derived, never a separate table. */
export interface ConflictCenterResponse {
  fact_pairs: FactConflictResponse[];
  relation_pairs: RelationConflictPairDto[];
  evidence: GraphEvidenceDto[];
  records: PublishRecordDto[];
}

export type ConflictActionDto = "keep_a" | "keep_b" | "deprecate_both" | "mark_review";

/** `POST /v3/graphs/:id/conflicts/resolve`; state-idempotent. */
export interface ResolveConflictRequest {
  fact_a: string;
  fact_b: string;
  action: ConflictActionDto;
  reason?: string;
}

export interface ResolveConflictResponse {
  action: ConflictActionDto;
  /** false when the requested state already held (replay). */
  applied: boolean;
  facts: Array<{ public_id: string; status: KnowledgeStatusDto; version: number }>;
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
