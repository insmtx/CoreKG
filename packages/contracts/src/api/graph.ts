import { z } from "zod";
import { sourceCandidateSchema, type SourceCandidateDto } from "./candidate.js";
import { entityAliasesInputSchema } from "./entity.js";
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

export type GraphSearchKindDto = "entity" | "relation" | "fact" | "event";
export type GraphSearchModeDto = "keyword" | "semantic" | "hybrid";

/** `GET /v3/graphs/:id/nodes/search` query; kinds defaults to all four. */
export const graphNodeSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(2000),
  kinds: z.array(z.enum(["entity", "relation", "fact", "event"])).min(1).optional(),
  mode: z.enum(["keyword", "semantic", "hybrid"]).optional(),
  as_of: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export type GraphNodeSearchQuery = z.infer<typeof graphNodeSearchQuerySchema>;

/** Evidence on a search hit; content clipped at the boundary. */
export interface GraphNodeSearchEvidenceDto {
  public_id: string;
  type: string;
  page: number | null;
  block_id: string | null;
  content: string;
}

export interface GraphNodeSearchHitDto {
  kind: GraphSearchKindDto;
  public_id: string;
  title: string;
  content: string;
  score: number;
  evidence: GraphNodeSearchEvidenceDto[];
}

export interface GraphNodeSearchResponse {
  items: GraphNodeSearchHitDto[];
  next_cursor: string | null;
  /** Explicit degradations (vector_unavailable, index_stale_fallback, ...). */
  degraded: string[];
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

// ---------------------------------------------------------------------------
// Task 3.1: paths, subgraph, class/visibility PATCH, bulk, export.
// ---------------------------------------------------------------------------

export const graphDirectionSchema = z.enum(["out", "in", "both"]);

const graphVisibilitySchema = z.enum(["space", "restricted"]);
const graphIsoTimestamp = z.iso.datetime();

/** `POST /v3/graphs/:id/paths`; bounded simple-path search between two nodes. */
export const graphPathsRequestSchema = z.strictObject({
  from: z.string().min(1),
  to: z.string().min(1),
  max_depth: z.number().int().min(1).max(5).default(3),
  limit: z.number().int().min(1).max(20).default(5),
  direction: graphDirectionSchema.default("both"),
  edge_type_id: z.number().int().positive().nullable().optional(),
  as_of: graphIsoTimestamp.optional(),
  /**
   * Accepted ISO instant, but relation/entity rows have no revision history,
   * so recorded-time filtering is a no-op (same limitation as node timelines).
   */
  recorded_as_of: graphIsoTimestamp.optional(),
});
export type GraphPathsRequest = z.infer<typeof graphPathsRequestSchema>;

/**
 * One simple path; nodes/edges reuse the interface-only EntityResponse /
 * GraphRelationDto DTOs, validated structurally like objectHistory revisions.
 */
export const graphPathSchema = z.strictObject({
  nodes: z.array(z.record(z.string(), z.unknown())),
  edges: z.array(z.record(z.string(), z.unknown())),
  length: z.number().int().min(0),
});
export const graphPathsResponseSchema = z.strictObject({
  paths: z.array(graphPathSchema),
  truncated: z.boolean(),
});
export interface GraphPath {
  nodes: EntityResponse[];
  edges: GraphRelationDto[];
  /** Edge count; 0 for the from===to trivial path. */
  length: number;
}
export interface GraphPathsResponse {
  paths: GraphPath[];
  truncated: boolean;
}

/** `POST /v3/graphs/:id/subgraph`; multi-start bounded neighborhood. */
export const graphSubgraphRequestSchema = z.strictObject({
  start_ids: z.array(z.string().min(1)).min(1).max(50),
  depth: z.number().int().min(1).max(3).default(1),
  direction: graphDirectionSchema.default("both"),
  edge_type_id: z.number().int().positive().nullable().optional(),
  tag_ids: z.array(z.number().int().positive()).optional(),
  as_of: graphIsoTimestamp.optional(),
  limit: z.number().int().min(1).max(500).default(200),
}).superRefine((value, ctx) => {
  if (new Set(value.start_ids).size !== value.start_ids.length) {
    ctx.addIssue({ code: "custom", path: ["start_ids"], message: "start_ids must be unique" });
  }
});
export type GraphSubgraphRequest = z.infer<typeof graphSubgraphRequestSchema>;

export const graphSubgraphResponseSchema = z.strictObject({
  nodes: z.array(z.record(z.string(), z.unknown())),
  edges: z.array(z.record(z.string(), z.unknown())),
  truncated: z.boolean(),
});
export interface GraphSubgraphResponse {
  nodes: EntityResponse[];
  edges: GraphRelationDto[];
  truncated: boolean;
}

/** PATCH node body: existing name/properties/aliases plus class/visibility. */
export const graphNodePatchSchema = z.strictObject({
  name: z.string().min(1).max(200).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  aliases: entityAliasesInputSchema.optional(),
  class: z.string().min(1).max(64).optional(),
  visibility: graphVisibilitySchema.optional(),
});
export type GraphNodePatchRequest = z.infer<typeof graphNodePatchSchema>;

/** PATCH graph relation body: existing fields plus visibility. */
export const graphRelationPatchSchema = z.strictObject({
  type_id: z.number().int().positive().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  valid_from: graphIsoTimestamp.optional(),
  valid_to: graphIsoTimestamp.nullable().optional(),
  visibility: graphVisibilitySchema.optional(),
});
export type GraphRelationPatchRequest = z.infer<typeof graphRelationPatchSchema>;

const graphBulkOpSchema = z.enum(["update_visibility", "update_class", "deprecate", "delete"]);
const graphBulkTargetSchema = z.enum(["entity", "relation", "fact", "event"]);

/** `POST /v3/graphs/:id/bulk/preview` and `/bulk`; combos refined below. */
export const graphBulkRequestSchema = z.strictObject({
  op: graphBulkOpSchema,
  target_type: graphBulkTargetSchema,
  ids: z.array(z.string().min(1)).min(1).max(200),
  patch: z.strictObject({
    visibility: graphVisibilitySchema.optional(),
    class: z.string().min(1).max(64).optional(),
  }).optional(),
  mode: z.literal("partial").optional(),
}).superRefine((value, ctx) => {
  const issue = (path: (string | number)[], message: string): void => {
    ctx.addIssue({ code: "custom", path, message });
  };
  if (new Set(value.ids).size !== value.ids.length) {
    issue(["ids"], "ids must be unique");
  }
  if (value.op === "update_class") {
    if (value.target_type !== "entity") issue(["target_type"], "update_class requires target_type entity");
    if (value.patch?.class === undefined) issue(["patch", "class"], "update_class requires patch.class");
    if (value.patch?.visibility !== undefined) issue(["patch", "visibility"], "update_class forbids patch.visibility");
  } else if (value.op === "update_visibility") {
    if (value.target_type !== "entity" && value.target_type !== "relation") {
      issue(["target_type"], "update_visibility requires target_type entity or relation");
    }
    if (value.patch?.visibility === undefined) issue(["patch", "visibility"], "update_visibility requires patch.visibility");
    if (value.patch?.class !== undefined) issue(["patch", "class"], "update_visibility forbids patch.class");
  } else if (value.patch !== undefined) {
    issue(["patch"], `${value.op} forbids patch`);
  }
});
export type GraphBulkRequest = z.infer<typeof graphBulkRequestSchema>;
export type GraphBulkOp = z.infer<typeof graphBulkOpSchema>;
export type GraphBulkTargetType = z.infer<typeof graphBulkTargetSchema>;

/** Objects a blocked operation would break; reasons are human-readable. */
export const graphBulkAffectedSchema = z.strictObject({
  target_type: graphBulkTargetSchema,
  public_id: z.string(),
  reasons: z.array(z.string()),
});
export type GraphBulkAffected = z.infer<typeof graphBulkAffectedSchema>;

export const graphBulkPreviewResponseSchema = z.strictObject({
  op: graphBulkOpSchema,
  target_type: graphBulkTargetSchema,
  items: z.array(z.strictObject({
    public_id: z.string(),
    executable: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    affected: z.array(graphBulkAffectedSchema),
  })),
});
export type GraphBulkPreviewResponse = z.infer<typeof graphBulkPreviewResponseSchema>;

export const graphBulkResponseSchema = z.strictObject({
  succeeded: z.array(z.string()),
  failed: z.array(z.strictObject({
    public_id: z.string(),
    code: z.string(),
    message: z.string(),
    affected: z.array(graphBulkAffectedSchema),
  })),
});
export type GraphBulkResponse = z.infer<typeof graphBulkResponseSchema>;

const exportFactValueSchema = z.strictObject({
  type: z.enum(["string", "number", "time", "bool"]),
  value: z.unknown(),
});

/**
 * `GET /v3/graphs/:id/export?format=json` document. Public ids only, stable
 * orders; round-trips through graphImportItemsFromExport (relations only —
 * facts/events/aliases/visibility/properties are not recreated by import).
 */
export const graphExportDocumentSchema = z.strictObject({
  schema_version: z.literal(1),
  graph: z.strictObject({
    public_id: z.string(),
    name: z.string(),
    description: z.string(),
  }),
  ontologies: z.strictObject({
    local: z.strictObject({
      tags: z.array(z.strictObject({
        key: z.string(),
        name: z.string(),
        description: z.string(),
        properties: z.array(z.strictObject({
          name: z.string(),
          type: z.enum(["string", "number", "time", "bool"]),
          required: z.boolean(),
        })),
      })),
      edges: z.array(z.strictObject({
        name: z.string(),
        source: z.string().optional(),
        target: z.string().optional(),
      })),
    }),
    inherited_refs: z.array(z.strictObject({
      layer: z.enum(["platform", "industry", "customer"]),
      ontology_public_id: z.string(),
      version: z.number().int(),
      family_public_id: z.string().nullable(),
    })),
  }),
  entities: z.array(z.strictObject({
    public_id: z.string(),
    class: z.string(),
    class_key: z.string(),
    name: z.string(),
    properties: z.record(z.string(), z.unknown()),
    visibility: graphVisibilitySchema,
    version: z.number().int(),
    aliases: z.array(z.string()),
  })),
  relations: z.array(z.strictObject({
    public_id: z.string(),
    type: z.string(),
    /** Nullable: pre-v3.6 legacy relation rows carry no relation_key. */
    type_key: z.string().nullable(),
    subject: z.string(),
    object: z.string(),
    properties: z.record(z.string(), z.unknown()),
    valid_from: z.string(),
    valid_to: z.string().nullable(),
    visibility: graphVisibilitySchema,
    version: z.number().int(),
  })),
  facts: z.array(z.strictObject({
    public_id: z.string(),
    subject: z.string(),
    predicate: z.string(),
    value: exportFactValueSchema,
    valid_from: z.string(),
    valid_to: z.string().nullable(),
    visibility: graphVisibilitySchema,
    version: z.number().int(),
  })),
  events: z.array(z.strictObject({
    public_id: z.string(),
    subject: z.string(),
    event_type: z.string(),
    occurred_at: z.string(),
    properties: z.record(z.string(), z.unknown()),
    visibility: graphVisibilitySchema,
    version: z.number().int(),
  })),
});
export type GraphExportDocument = z.infer<typeof graphExportDocumentSchema>;
