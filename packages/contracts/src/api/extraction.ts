import { z } from "zod";

/** Extraction run lifecycle (design §6.4); `budget_exceeded` keeps produced candidates. */
export const extractionRunStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "budget_exceeded",
]);
export type ExtractionRunStatusDto = z.infer<typeof extractionRunStatusSchema>;

export const extractionBlockStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "skipped_budget",
]);
export type ExtractionBlockStatusDto = z.infer<typeof extractionBlockStatusSchema>;

/**
 * POST /v3/graphs/:id/extractions body. `document_ids` selects current parsed
 * versions; `document_version_ids` selects specific parsed versions (may be
 * non-current). The two selectors are mutually exclusive.
 */
export const extractionTriggerRequestSchema = z
  .strictObject({
    document_ids: z.array(z.string().min(1)).min(1).optional(),
    document_version_ids: z.array(z.string().min(1)).min(1).optional(),
    model_profile_id: z.string().min(1).optional(),
    prompt_version: z.string().min(1).optional(),
    max_input_chars: z.number().int().min(1).max(2000000).optional(),
  })
  .refine(
    (body) => body.document_ids === undefined || body.document_version_ids === undefined,
    { message: "document_ids and document_version_ids are mutually exclusive" },
  );
export type ExtractionTriggerRequest = z.infer<typeof extractionTriggerRequestSchema>;

/** Reproducible input snapshot persisted at trigger time (`run_snapshot`). */
export const extractionRunSnapshotSchema = z.strictObject({
  schema_version: z.literal(1),
  document_version_id: z.string(),
  document_content_hash: z.string(),
  passage_set_hash: z.string(),
  effective_ontology_version_id: z.string().nullable(),
  effective_ontology_content_hash: z.string().nullable(),
  model_profile_id: z.string().nullable(),
  /** Resolved model identity; `"unresolved"` when the gateway cannot resolve it. */
  model: z.string(),
  model_version: z.string(),
  provider_id: z.string(),
  provider_name: z.string(),
  provider_type: z.string(),
  prompt_version: z.string(),
  prompt_template_hash: z.string(),
  rendered_prompt_hash: z.string(),
  parameters: z.strictObject({
    temperature: z.number(),
    max_tokens: z.number().int(),
    max_batch_tokens: z.number().int(),
    max_input_chars: z.number().int(),
  }),
  output_schema_version: z.literal(1),
  pipeline_version: z.string(),
});
export type ExtractionRunSnapshotDto = z.infer<typeof extractionRunSnapshotSchema>;

/** Reference to persisted actual outputs; raw snapshots stay in block rows. */
export const extractionOutputSnapshotRefSchema = z.strictObject({
  schema_version: z.literal(1),
  storage: z.literal("block_rows"),
  content_hash: z.string(),
  blocks: z.array(
    z.strictObject({
      block_index: z.number().int().nonnegative(),
      input_hash: z.string(),
      status: extractionBlockStatusSchema,
      output_content_hash: z.string().nullable(),
    }),
  ),
});
export type ExtractionOutputSnapshotRefDto = z.infer<typeof extractionOutputSnapshotRefSchema>;

/** Block progress summary; raw model output never crosses the API. */
export const extractionBlockSummarySchema = z.strictObject({
  block_index: z.number().int().nonnegative(),
  input_hash: z.string(),
  passage_count: z.number().int().nonnegative(),
  status: extractionBlockStatusSchema,
  attempt: z.number().int().min(1),
  error: z.string(),
  output_content_hash: z.string().nullable(),
});
export type ExtractionBlockSummaryDto = z.infer<typeof extractionBlockSummarySchema>;

/** Run DTO shared by trigger/list/get/retry responses. */
export const extractionRunResponseSchema = z.strictObject({
  public_id: z.string(),
  namespace_id: z.number().int(),
  status: extractionRunStatusSchema,
  block_total: z.number().int().nonnegative(),
  block_done: z.number().int().nonnegative(),
  failed_blocks: z.array(z.number().int().nonnegative()),
  failures: z.array(z.unknown()),
  error: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  document_id: z.string(),
  document_version_id: z.string(),
  document_title: z.string(),
  prompt_version: z.string(),
  model_profile_id: z.string().nullable(),
  effective_ontology_version_id: z.string().nullable(),
  max_input_chars: z.number().int().min(1).max(2000000),
  retry_count: z.number().int().nonnegative(),
  /** Legacy runs created before snapshots keep `{}`. */
  run_snapshot: z.record(z.string(), z.unknown()),
  output_snapshot_ref: extractionOutputSnapshotRefSchema.nullable(),
  blocks: z.array(extractionBlockSummarySchema),
});
export type ExtractionRunResponse = z.infer<typeof extractionRunResponseSchema>;

export const extractionRunListResponseSchema = z.strictObject({
  items: z.array(extractionRunResponseSchema),
  /** Keyset cursor (run id, descending); null when no further page. */
  next_cursor: z.string().nullable(),
});
export type ExtractionRunListResponse = z.infer<typeof extractionRunListResponseSchema>;
