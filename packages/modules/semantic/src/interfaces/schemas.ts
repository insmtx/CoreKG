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

export const createEntityBody = z.strictObject({
  space_id: z.string().min(1),
  class: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  properties: z.record(z.string(), z.unknown()).optional(),
  visibility: visibilityInput,
  confidence: confidenceInput,
});

export const createRelationBody = z.strictObject({
  space_id: z.string().min(1),
  subject_id: z.string().min(1),
  type: z.string().min(1).max(64),
  object_id: z.string().min(1),
  properties: z.record(z.string(), z.unknown()).optional(),
  valid_from: timestamp.optional(),
  valid_to: timestamp.nullish(),
  visibility: visibilityInput,
  confidence: confidenceInput,
});

export const createFactBody = z.strictObject({
  space_id: z.string().min(1),
  subject_id: z.string().min(1),
  predicate: predicateSchema,
  value: factValueSchema,
  valid_from: timestamp.optional(),
  valid_to: timestamp.nullish(),
  visibility: visibilityInput,
  confidence: confidenceInput,
});

export const createEventBody = z.strictObject({
  space_id: z.string().min(1),
  subject_id: z.string().min(1),
  event_type: z.string().min(1).max(64),
  occurred_at: timestamp,
  properties: z.record(z.string(), z.unknown()).optional(),
  visibility: visibilityInput,
  confidence: confidenceInput,
});

export const decisionBody = z.strictObject({
  reason: z.string().min(1).max(2000),
});

export const splitBody = z.strictObject({
  names: z.array(z.string().min(1).max(200)).min(1).max(50),
  reason: z.string().min(1).max(2000),
});
