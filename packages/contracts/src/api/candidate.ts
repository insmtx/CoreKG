import { z } from "zod";
import { candidateValidationErrorSchema, evidenceSpanSchema } from "../candidate-evidence.js";

/** Candidate lifecycle (design §6.4); `published` replaces legacy accepted/merged. */
export const candidateStatusSchema = z.enum([
  "proposed",
  "under_review",
  "conflicted",
  "published",
  "rejected",
]);
export type CandidateStatusDto = z.infer<typeof candidateStatusSchema>;

export const candidateTargetTypeSchema = z.enum(["entity", "relation", "fact", "event"]);
export type CandidateTargetTypeDto = z.infer<typeof candidateTargetTypeSchema>;

/** How a candidate maps to a formal graph object. */
export const candidateLinkKindSchema = z.enum(["created", "merged_into", "split_into", "updated"]);
export type CandidateLinkKindDto = z.infer<typeof candidateLinkKindSchema>;

/** Same shape as the curation review evidence item. */
export const candidateEvidenceSchema = z.strictObject({
  public_id: z.string(),
  content: z.string(),
  page: z.number().int().nullable(),
  document_id: z.string().nullable(),
});
export type CandidateEvidenceDto = z.infer<typeof candidateEvidenceSchema>;

export const candidatePublicationSchema = z.strictObject({
  target_type: candidateTargetTypeSchema,
  target_public_id: z.string(),
  link_kind: candidateLinkKindSchema,
  publish_record_public_id: z.string().nullable(),
  created_at: z.string(),
});
export type CandidatePublicationDto = z.infer<typeof candidatePublicationSchema>;

/** Reverse mapping item: graph object -> source candidates. */
export const sourceCandidateSchema = z.strictObject({
  candidate_public_id: z.string(),
  run_public_id: z.string(),
  target_type: candidateTargetTypeSchema,
  target_public_id: z.string(),
  link_kind: candidateLinkKindSchema,
  publish_record_public_id: z.string().nullable(),
  created_at: z.string(),
});
export type SourceCandidateDto = z.infer<typeof sourceCandidateSchema>;

const timestamp = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "invalid timestamp");

const factValueSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("string"), value: z.string() }),
  z.strictObject({ type: z.literal("number"), value: z.number().finite() }),
  z.strictObject({ type: z.literal("time"), value: timestamp }),
  z.strictObject({ type: z.literal("bool"), value: z.boolean() }),
]);

const internalId = z.number().int().positive();

/**
 * Stored candidate payload shapes (Task 2.4 ruling 3): logical keys plus the
 * resolved internal class/type ids when the bound EOV resolves them. PATCH
 * edits round-trip these shapes; `class_id`/`type_id`/`*_tag_id` are optional
 * on input and re-resolved by the candidate validator.
 */
export const candidateEntityPayloadSchema = z.strictObject({
  class: z.string().min(1).max(200),
  class_id: internalId.nullable().optional(),
  name: z.string().min(1).max(200),
  properties: z.record(z.string(), z.unknown()).optional(),
  evidence_spans: z.array(evidenceSpanSchema).optional(),
});
export type CandidateEntityPayloadDto = z.infer<typeof candidateEntityPayloadSchema>;

export const candidateRelationPayloadSchema = z.strictObject({
  type: z.string().min(1).max(64),
  type_id: internalId.nullable().optional(),
  subject_name: z.string().min(1).max(200),
  object_name: z.string().min(1).max(200),
  subject_tag_id: internalId.nullable().optional(),
  object_tag_id: internalId.nullable().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  evidence_spans: z.array(evidenceSpanSchema).optional(),
});
export type CandidateRelationPayloadDto = z.infer<typeof candidateRelationPayloadSchema>;

export const candidateFactPayloadSchema = z.strictObject({
  subject_name: z.string().min(1).max(200),
  subject_tag_id: internalId.nullable().optional(),
  predicate: z.string().min(1).max(64),
  value: factValueSchema,
  valid_from: timestamp.optional(),
  valid_to: timestamp.nullish(),
  evidence_spans: z.array(evidenceSpanSchema).optional(),
});
export type CandidateFactPayloadDto = z.infer<typeof candidateFactPayloadSchema>;

export const candidateEventPayloadSchema = z.strictObject({
  subject_name: z.string().min(1).max(200),
  subject_tag_id: internalId.nullable().optional(),
  event_type: z.string().min(1).max(64),
  occurred_at: timestamp,
  properties: z.record(z.string(), z.unknown()).optional(),
  evidence_spans: z.array(evidenceSpanSchema).optional(),
});
export type CandidateEventPayloadDto = z.infer<typeof candidateEventPayloadSchema>;

export const candidatePayloadSchemas = {
  entity: candidateEntityPayloadSchema,
  relation: candidateRelationPayloadSchema,
  fact: candidateFactPayloadSchema,
  event: candidateEventPayloadSchema,
} as const;

/** Candidate list item; detail/PATCH responses extend it with `publications`. */
export const candidateItemSchema = z.strictObject({
  public_id: z.string(),
  namespace_id: z.number().int(),
  /** Extraction run public id. */
  run_id: z.string(),
  target_type: candidateTargetTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  confidence: z.number().nullable(),
  status: candidateStatusSchema,
  version: z.number().int().min(1),
  validation_errors: z.array(candidateValidationErrorSchema),
  /** Editor user public id. */
  edited_by: z.string().nullable(),
  edited_at: z.string().nullable(),
  /** Bound EOV public id at last validation. */
  effective_ontology_version_id: z.string().nullable(),
  evidence_spans: z.array(evidenceSpanSchema),
  evidence: z.array(candidateEvidenceSchema),
  evidence_count: z.number().int().nonnegative(),
});
export type CandidateItemDto = z.infer<typeof candidateItemSchema>;

export const candidateDetailSchema = candidateItemSchema.extend({
  publications: z.array(candidatePublicationSchema),
});
export type CandidateDetailDto = z.infer<typeof candidateDetailSchema>;

export const candidateListResponseSchema = z.strictObject({
  items: z.array(candidateItemSchema),
  next_cursor: z.string().nullable(),
});
export type CandidateListResponse = z.infer<typeof candidateListResponseSchema>;

/** PATCH /v3/candidates/:id body; payload must match the target_type schema. */
export const candidateEditRequestSchema = z.strictObject({
  payload: z.record(z.string(), z.unknown()),
  version: z.number().int().min(1),
  reason: z.string().max(1000).optional(),
});
export type CandidateEditRequest = z.infer<typeof candidateEditRequestSchema>;

export const sourceCandidateListResponseSchema = z.strictObject({
  items: z.array(sourceCandidateSchema),
});
export type SourceCandidateListResponse = z.infer<typeof sourceCandidateListResponseSchema>;
