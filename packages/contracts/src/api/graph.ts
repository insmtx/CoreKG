import { z } from "zod";
import { sourceCandidateSchema, type SourceCandidateDto } from "./candidate.js";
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

/** Processing actions recorded in publish_records (design §6.6, Task 2.5). */
export type PublishRecordActionDto = "publish" | "update" | "deprecate" | "delete" | "restore";

export type PublishRecordActorTypeDto = "user" | "api_key" | "system";

/** One processing record from publish_records, public ids only. */
export interface PublishRecordDto {
  public_id: string;
  target_type: "entity" | "relation" | "fact" | "event";
  target_public_id: string;
  version: number;
  action: PublishRecordActionDto;
  changed_by: string | null;
  reason: string;
  created_at: string;
  /** Public EOV id; null for legacy records and unbound graphs. */
  effective_ontology_version_id: string | null;
  actor_type: PublishRecordActorTypeDto;
  /** Stage 2 automatic publication stays off: always false in stage 1. */
  auto: boolean;
  policy_hash: string | null;
  /** Public id of the source record a restore undoes; null otherwise. */
  restored_from: string | null;
}

const publishRecordActionSchema = z.enum(["publish", "update", "deprecate", "delete", "restore"]);

export const publishRecordSchema = z.strictObject({
  public_id: z.string(),
  target_type: z.enum(["entity", "relation", "fact", "event"]),
  target_public_id: z.string(),
  version: z.number().int(),
  action: publishRecordActionSchema,
  changed_by: z.string().nullable(),
  reason: z.string(),
  created_at: z.string(),
  effective_ontology_version_id: z.string().nullable(),
  actor_type: z.enum(["user", "api_key", "system"]),
  auto: z.boolean(),
  policy_hash: z.string().nullable(),
  restored_from: z.string().nullable(),
});

export const publishRecordListResponseSchema = z.strictObject({
  items: z.array(publishRecordSchema),
  next_cursor: z.string().nullable(),
});
export type PublishRecordListResponse = z.infer<typeof publishRecordListResponseSchema>;

// Includes `active` (stage-0 legacy rows) and `merged`: snapshots capture the
// row's status verbatim, so every KnowledgeStatus must parse.
const snapshotStatusSchema = z.enum([
  "proposed", "reviewing", "verified", "published", "rejected", "conflicted", "deprecated",
  "active", "merged",
]);
const snapshotVisibilitySchema = z.enum(["space", "restricted"]);
const snapshotFactValueSchema = z.object({
  type: z.enum(["string", "number", "time", "bool"]),
  value: z.unknown(),
});

/**
 * Versioned full-object snapshot stored on publish records (Task 2.5).
 * snake_case, ISO timestamps, public/logical ids; numeric ontology ids are
 * exposed like the existing graph APIs. `schema_version` gates future shapes.
 */
export const graphObjectSnapshotSchema = z.discriminatedUnion("target_type", [
  z.strictObject({
    schema_version: z.literal(1),
    target_type: z.literal("entity"),
    public_id: z.string(),
    class_id: z.number().int(),
    class_key: z.string(),
    name: z.string(),
    properties: z.record(z.string(), z.unknown()),
    visibility: snapshotVisibilitySchema,
    status: snapshotStatusSchema,
    version: z.number().int(),
    confidence: z.number().nullable(),
    merged_into: z.string().nullable(),
    effective_ontology_version_id: z.string().nullable(),
    aliases: z.array(z.strictObject({ alias: z.string(), source: z.string() })),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    target_type: z.literal("relation"),
    public_id: z.string(),
    relation_type_id: z.number().int(),
    // Nullable: pre-v3.6 legacy relation rows carry no relation_key.
    relation_key: z.string().nullable(),
    subject_public_id: z.string(),
    object_public_id: z.string(),
    properties: z.record(z.string(), z.unknown()),
    valid_from: z.string(),
    valid_to: z.string().nullable(),
    visibility: snapshotVisibilitySchema,
    status: snapshotStatusSchema,
    version: z.number().int(),
    confidence: z.number().nullable(),
    effective_ontology_version_id: z.string().nullable(),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    target_type: z.literal("fact"),
    public_id: z.string(),
    subject_public_id: z.string(),
    predicate: z.string(),
    property_key: z.string().nullable(),
    property_id: z.number().int().nullable(),
    value: snapshotFactValueSchema,
    valid_from: z.string(),
    valid_to: z.string().nullable(),
    recorded_at: z.string(),
    visibility: snapshotVisibilitySchema,
    status: snapshotStatusSchema,
    version: z.number().int(),
    confidence: z.number().nullable(),
    effective_ontology_version_id: z.string().nullable(),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    target_type: z.literal("event"),
    public_id: z.string(),
    subject_public_id: z.string(),
    event_type: z.string(),
    occurred_at: z.string(),
    recorded_at: z.string(),
    properties: z.record(z.string(), z.unknown()),
    visibility: snapshotVisibilitySchema,
    status: snapshotStatusSchema,
    version: z.number().int(),
    confidence: z.number().nullable(),
    effective_ontology_version_id: z.string().nullable(),
  }),
]);
export type GraphObjectSnapshot = z.infer<typeof graphObjectSnapshotSchema>;

export const publishRecordDiffEntrySchema = z.strictObject({
  field: z.string(),
  before: z.unknown(),
  after: z.unknown(),
});
export type PublishRecordDiffEntry = z.infer<typeof publishRecordDiffEntrySchema>;

export const publishRecordDetailSchema = publishRecordSchema.extend({
  snapshot_before: graphObjectSnapshotSchema.nullable(),
  snapshot_after: graphObjectSnapshotSchema.nullable(),
  diff: z.array(publishRecordDiffEntrySchema),
});
export type PublishRecordDetailDto = z.infer<typeof publishRecordDetailSchema>;

export interface ObjectHistoryOperationDto {
  public_id: string;
  operation_type: string;
  change_action: string;
  before_version: number | null;
  after_version: number | null;
  revert_status: string;
  created_at: string;
}

/** `GET /v3/{entities,relations,facts,events}/:id/history` (Task 2.5). */
export interface ObjectHistoryResponse {
  target_type: "entity" | "relation" | "fact" | "event";
  target_public_id: string;
  publish_records: PublishRecordDto[];
  revisions: Array<FactRevisionResponse | EventRevisionResponse>;
  entity_operations: ObjectHistoryOperationDto[];
  source_candidates: SourceCandidateDto[];
}

export const objectHistoryResponseSchema = z.strictObject({
  target_type: z.enum(["entity", "relation", "fact", "event"]),
  target_public_id: z.string(),
  publish_records: z.array(publishRecordSchema),
  // Revisions reuse the interface-only FactRevisionResponse/EventRevisionResponse contracts.
  revisions: z.array(z.record(z.string(), z.unknown())),
  entity_operations: z.array(z.strictObject({
    public_id: z.string(),
    operation_type: z.string(),
    change_action: z.string(),
    before_version: z.number().int().nullable(),
    after_version: z.number().int().nullable(),
    revert_status: z.string(),
    created_at: z.string(),
  })),
  source_candidates: z.array(sourceCandidateSchema),
});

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
