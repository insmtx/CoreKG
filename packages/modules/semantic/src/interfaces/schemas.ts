import {
  createEntityAliasBodySchema,
  entityAliasesInputSchema,
  entitySplitBodySchema,
} from "@corekg/contracts";
import { z } from "zod";

export const visibilitySchema = z.enum(["space", "restricted"]);
export const confidenceSchema = z.number().min(0).max(1);
export const confidenceInput = confidenceSchema.optional();
export const visibilityInput = visibilitySchema.optional();

/** JSON has no Date, so published payloads carry ISO timestamps. */
export const timestamp = z.coerce.date();

export const factValueSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("string"), value: z.string() }),
  z.strictObject({ type: z.literal("number"), value: z.number() }),
  z.strictObject({ type: z.literal("time"), value: timestamp }),
  z.strictObject({ type: z.literal("bool"), value: z.boolean() }),
]);

export const predicateSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);

function hasNamespace(value: { namespace_id?: string | undefined }): boolean {
  return value.namespace_id !== undefined;
}

const namespaceRefinement = {
  message: "namespace_id is required",
  path: ["namespace_id"],
};

export const createEntityBody = z.strictObject({
    namespace_id: z.string().min(1).optional(),
    class: z.string().min(1).max(64),
    name: z.string().min(1).max(200),
    properties: z.record(z.string(), z.unknown()).optional(),
    visibility: visibilityInput,
    confidence: confidenceInput,
    aliases: entityAliasesInputSchema.optional(),
  }).refine(hasNamespace, namespaceRefinement);

/** POST /v3/entities/:id/aliases; source defaults to manual in the service. */
export const addAliasBody = createEntityAliasBodySchema;

export const createRelationBody = z.strictObject({
    namespace_id: z.string().min(1).optional(),
    subject_id: z.string().min(1),
    type: z.string().min(1).max(64),
    object_id: z.string().min(1),
    properties: z.record(z.string(), z.unknown()).optional(),
    valid_from: timestamp.optional(),
    valid_to: timestamp.nullish(),
    visibility: visibilityInput,
    confidence: confidenceInput,
  }).refine(hasNamespace, namespaceRefinement);

export const createFactBody = z.strictObject({
    namespace_id: z.string().min(1).optional(),
    subject_id: z.string().min(1),
    predicate: predicateSchema,
    value: factValueSchema,
    valid_from: timestamp.optional(),
    valid_to: timestamp.nullish(),
    visibility: visibilityInput,
    confidence: confidenceInput,
  }).refine(hasNamespace, namespaceRefinement);

export const createEventBody = z.strictObject({
    namespace_id: z.string().min(1).optional(),
    subject_id: z.string().min(1),
    event_type: z.string().min(1).max(64),
    occurred_at: timestamp,
    properties: z.record(z.string(), z.unknown()).optional(),
    visibility: visibilityInput,
    confidence: confidenceInput,
  }).refine(hasNamespace, namespaceRefinement);

/** PATCH carries the optimistic-lock version the client last saw. */
export const updateFactBody = z.strictObject({
    namespace_id: z.string().min(1).optional(),
    version: z.number().int().min(1),
    value: factValueSchema.optional(),
    valid_from: timestamp.optional(),
    valid_to: timestamp.nullish(),
    visibility: visibilityInput,
    confidence: confidenceInput,
    reason: z.string().max(2000).optional(),
  }).refine(hasNamespace, namespaceRefinement);

export const updateEventBody = z.strictObject({
    namespace_id: z.string().min(1).optional(),
    version: z.number().int().min(1),
    event_type: z.string().min(1).max(64).optional(),
    occurred_at: timestamp.optional(),
    properties: z.record(z.string(), z.unknown()).optional(),
    visibility: visibilityInput,
    confidence: confidenceInput,
    reason: z.string().max(2000).optional(),
  }).refine(hasNamespace, namespaceRefinement);

/** Deprecation always records why; version is an optional extra guard. */
export const deprecateKnowledgeBody = z.strictObject({
    namespace_id: z.string().min(1).optional(),
    reason: z.string().min(1).max(2000),
    version: z.number().int().min(1).optional(),
  }).refine(hasNamespace, namespaceRefinement);

export const resolveConflictBody = z.strictObject({
  fact_a: z.string().min(1),
  fact_b: z.string().min(1),
  action: z.enum(["keep_a", "keep_b", "deprecate_both", "mark_review"]),
  reason: z.string().max(2000).optional(),
});

export const decisionBody = z.strictObject({
  reason: z.string().min(1).max(2000),
});

/** Split body contract lives in @corekg/contracts; one authoritative definition. */
export const splitBody = entitySplitBodySchema;

export const revertBody = z.strictObject({
  idempotency_key: z.string().min(1).max(128),
  reason: z.string().min(1).max(2000),
});

/** Graph vocabulary: tag = ontology class, edge = ontology relation. */
const vocabularyName = z.string().min(1).max(64);
const description = z.string().max(2000);

export const graphPropertyBody = z.strictObject({
  name: vocabularyName,
  type: z.enum(["string", "number", "time", "bool"]),
  required: z.boolean().optional(),
});

export const createTagBody = z.strictObject({
  name: vocabularyName,
  description: description.optional(),
  properties: z.array(graphPropertyBody).max(50).optional(),
});

export const updateTagBody = z.strictObject({
  name: vocabularyName.optional(),
  description: description.optional(),
  properties: z.array(graphPropertyBody).max(50).optional(),
});

export const recognizeBody = z.strictObject({
  scene: z.enum(["graph_entity_types"]),
  input: z.string().trim().min(1).max(20000),
  context: z.record(z.string(), z.unknown()).optional(),
  namespace_id: z.string().min(1),
});

export const createEdgeBody = z.strictObject({
  name: vocabularyName,
  source_tag_id: z.number().int().positive().nullish(),
  target_tag_id: z.number().int().positive().nullish(),
});

export const updateEdgeBody = z.strictObject({
  source_tag_id: z.number().int().positive().nullish(),
  target_tag_id: z.number().int().positive().nullish(),
});

export const graphTemplateBody = z.strictObject({
  tags: z
    .array(
      z.strictObject({
        name: vocabularyName,
        description: description.optional(),
        properties: z.array(graphPropertyBody).max(50).optional(),
      }),
    )
    .max(100),
  edges: z
    .array(
      z.strictObject({
        name: vocabularyName,
        source: vocabularyName.optional(),
        target: vocabularyName.optional(),
      }),
    )
    .max(200),
});

export const createGraphBody = z.strictObject({
  namespace_id: z.string().min(1),
  name: z.string().min(1).max(200),
  description: description.optional(),
  template: graphTemplateBody.optional(),
});

export const updateGraphBody = z.strictObject({
  name: z.string().min(1).max(200).optional(),
  description: description.optional(),
  prevent_self_review: z.boolean().optional(),
  require_reviewer_role: z.enum(["manager", "owner"]).optional(),
});

export const graphQueryBody = z.strictObject({
  start: z.string().min(1),
  depth: z.number().int().min(1).max(3).optional(),
  direction: z.enum(["out", "in", "both"]).optional(),
  edge_type_id: z.number().int().positive().nullish(),
  as_of: timestamp.optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const createNodeBody = z.strictObject({
  tag_id: z.number().int().positive(),
  name: z.string().min(1).max(200),
  properties: z.record(z.string(), z.unknown()).optional(),
  visibility: visibilityInput,
  confidence: confidenceInput,
});

export const createGraphRelationBody = z.strictObject({
  type_id: z.number().int().positive(),
  subject: z.string().min(1),
  object: z.string().min(1),
  properties: z.record(z.string(), z.unknown()).optional(),
  valid_from: timestamp.optional(),
  valid_to: timestamp.nullish(),
  visibility: visibilityInput,
  confidence: confidenceInput,
});

export const updateNodeBody = z.strictObject({
  name: z.string().min(1).max(200).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  aliases: entityAliasesInputSchema.optional(),
});

export const updateGraphRelationBody = z.strictObject({
  type_id: z.number().int().positive().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  valid_from: timestamp.optional(),
  valid_to: timestamp.nullish(),
});
