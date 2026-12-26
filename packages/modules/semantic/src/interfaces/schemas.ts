import { createEntityAliasBodySchema, entityAliasesInputSchema } from "@corekg/contracts";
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

export const decisionBody = z.strictObject({
  reason: z.string().min(1).max(2000),
});

/** One split target: restore a merged child or create a sibling, optionally migrating objects. */
export const splitSelectionBody = z.strictObject({
  name: z.string().min(1).max(200),
  merged_entity_public_id: z.string().min(1).optional(),
  relations: z.array(z.string().min(1)).max(200).optional(),
  facts: z.array(z.string().min(1)).max(200).optional(),
  events: z.array(z.string().min(1)).max(200).optional(),
  aliases: z.array(z.string().min(1)).max(200).optional(),
});

export const splitBody = z
  .strictObject({
    names: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
    splits: z.array(splitSelectionBody).min(1).max(50).optional(),
    reason: z.string().min(1).max(2000),
    idempotency_key: z.string().min(1).max(128).optional(),
  })
  .refine((value) => value.names !== undefined || value.splits !== undefined, {
    message: "names or splits is required",
    path: ["splits"],
  });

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
