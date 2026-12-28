import { z } from "zod";

/** Cascade methods of the resolution matcher (design §6.2); layer 7 is human. */
export const resolutionMethodSchema = z.enum([
  "exact_name",
  "alias",
  "property",
  "embedding",
  "neighbor",
  "llm",
]);
export type ResolutionMethodDto = z.infer<typeof resolutionMethodSchema>;

export const resolutionCandidateStatusSchema = z.enum(["proposed", "accepted", "rejected"]);
export type ResolutionCandidateStatusDto = z.infer<typeof resolutionCandidateStatusSchema>;

/**
 * Structured LLM judgment. Every field is required: malformed model output is
 * rejected and recorded as a degraded layer, never persisted as a judgment.
 */
export const resolutionLlmResultSchema = z.strictObject({
  decision: z.enum(["same", "different", "uncertain"]),
  confidence: z.number().min(0).max(1),
  supporting_evidence: z.array(z.string()),
  contradicting_evidence: z.array(z.string()),
  reason: z.string(),
});
export type ResolutionLlmResult = z.infer<typeof resolutionLlmResultSchema>;

/** One cascade layer's evidence; `score: null` means the layer did not hit. */
export const resolutionLayerEvidenceSchema = z.object({
  layer: z.number().int().min(1).max(6),
  method: resolutionMethodSchema,
  score: z.number().min(0).max(1).nullable(),
  evidence: z.array(z.string()),
  skipped_reason: z.string().optional(),
});
export type ResolutionLayerEvidence = z.infer<typeof resolutionLayerEvidenceSchema>;

/** Persisted candidate explanation (`resolution_candidates.explanation`). */
export const resolutionExplanationSchema = z.object({
  schema_version: z.number().int().positive(),
  method: resolutionMethodSchema,
  score: z.number().min(0).max(1),
  layers: z.array(resolutionLayerEvidenceSchema),
  negative_evidence: z.array(z.string()),
  llm: resolutionLlmResultSchema.nullable(),
  degraded: z.array(z.string()),
});
export type ResolutionExplanation = z.infer<typeof resolutionExplanationSchema>;

/**
 * Public-safe entity snapshot for side-by-side candidate comparison.
 * Only readable entities reach this shape; unreadable pairs are excluded
 * from the list entirely (fail-closed, pushed into SQL).
 */
export const resolutionEntitySummarySchema = z.object({
  public_id: z.string(),
  name: z.string(),
  class_key: z.string().nullable(),
  class_name: z.string(),
  aliases: z.array(z.string()),
  properties: z.record(z.string(), z.unknown()),
  status: z.string(),
  merged_into: z.string().nullable(),
});
export type ResolutionEntitySummary = z.infer<typeof resolutionEntitySummarySchema>;

/** Candidate list item; public ids only, internal bigints never cross the API. */
export const resolutionCandidateSchema = z.object({
  public_id: z.string(),
  entity_a: z.string(),
  entity_b: z.string(),
  entity_a_summary: resolutionEntitySummarySchema,
  entity_b_summary: resolutionEntitySummarySchema,
  score: z.number().min(0).max(1),
  method: z.string(),
  status: resolutionCandidateStatusSchema,
  explanation: resolutionExplanationSchema.nullable(),
  match_input_hash: z.string().nullable(),
  matcher_version: z.string().nullable(),
  prompt_version: z.string().nullable(),
  /** Human decision audit; `decided_by` is the user's public id, never the internal id. */
  decided_at: z.string().nullable(),
  decided_by: z.string().nullable(),
  reason: z.string().nullable(),
});
export type ResolutionCandidate = z.infer<typeof resolutionCandidateSchema>;

export const resolutionCandidateListSchema = z.object({
  items: z.array(resolutionCandidateSchema),
  nextCursor: z.string().nullable(),
});
export type ResolutionCandidateList = z.infer<typeof resolutionCandidateListSchema>;

/** POST /v3/graphs/:id/resolutions/generate body. */
export const resolutionGenerateRequestSchema = z.strictObject({
  force: z.boolean().optional(),
});
export type ResolutionGenerateRequest = z.infer<typeof resolutionGenerateRequestSchema>;

export const resolutionGenerateResponseSchema = z.strictObject({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  queued: z.boolean(),
});
export type ResolutionGenerateResponse = z.infer<typeof resolutionGenerateResponseSchema>;

/**
 * POST /v3/resolutions/:id/merge body. Without a key the service derives the
 * deterministic `resolution-merge:<candidate>` key; a conflict retry sends a
 * new key to the same endpoint.
 */
export const resolutionMergeBodySchema = z.strictObject({
  reason: z.string().min(1).max(2000),
  idempotency_key: z.string().min(1).max(128).optional(),
});
export type ResolutionMergeRequest = z.infer<typeof resolutionMergeBodySchema>;

/** POST /v3/entities/:id/merge body: merge `:id` into the `into` target. */
export const entityMergeBodySchema = z.strictObject({
  into: z.string().min(1),
  reason: z.string().min(1).max(2000),
  idempotency_key: z.string().min(1).max(128).optional(),
});
export type EntityMergeRequest = z.infer<typeof entityMergeBodySchema>;
