import { z } from "zod";

export const workflowStageKindSchema = z.enum(["parser", "transform", "index", "publisher"]);
export const workflowContentKindSchema = z.enum(["text", "excel"]);
export const workflowRunStatusSchema = z.enum([
  "running",
  "succeeded",
  "blocked",
  "failed",
  "canceled",
]);
export const workflowStepStatusSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "skipped",
  "failed",
  "blocked",
]);
export const workflowStepKindSchema = z.enum([
  "source",
  "parser",
  "transform",
  "index",
  "publisher",
  "capability",
  "retriever",
]);

export const workflowStageSchema = z.object({
  kind: workflowStageKindSchema,
  plugin: z.string().min(1).max(255),
  config: z.record(z.string(), z.unknown()),
});

export const workflowProfileCreateSchema = z.object({
  namespace_id: z.string().min(1),
  name: z.string().trim().min(1).max(128),
  content_kind: workflowContentKindSchema.optional(),
  stages: z.array(workflowStageSchema).min(1).max(20),
});

export const workflowProfileVersionSchema = z.object({
  namespace_id: z.string().min(1),
  stages: z.array(workflowStageSchema).min(1).max(20),
  corpus_governance: z.unknown().optional(),
});

export const workflowStageResponseSchema = z.object({
  kind: workflowStageKindSchema,
  plugin: z.string(),
  config: z.record(z.string(), z.unknown()),
});

export const workflowProfileResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.number(),
  content_kind: workflowContentKindSchema,
  stages: z.array(workflowStageResponseSchema),
  corpus_governance: z.unknown(),
  is_default: z.boolean(),
  status: z.string(),
  namespace_id: z.string().nullable(),
});

export const workflowProfileListResponseSchema = z.object({
  items: z.array(workflowProfileResponseSchema),
});

export const workflowRunSummaryResponseSchema = z.object({
  id: z.string(),
  status: workflowRunStatusSchema,
  current_step: z.number(),
  error: z.string(),
  profile_id: z.string(),
  profile_name: z.string(),
  profile_version: z.number(),
  document_id: z.string(),
  document_title: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

export const workflowRunListResponseSchema = z.object({
  items: z.array(workflowRunSummaryResponseSchema),
  total: z.number(),
  offset: z.number(),
  limit: z.number(),
});

export const workflowStepResponseSchema = z.object({
  id: z.string(),
  step_no: z.number(),
  kind: workflowStepKindSchema,
  plugin: z.string(),
  plugin_version: z.string(),
  config: z.unknown(),
  config_hash: z.string(),
  status: workflowStepStatusSchema,
  input: z.unknown(),
  output: z.unknown(),
  error: z.string(),
});

export const workflowRunDetailResponseSchema = workflowRunSummaryResponseSchema.extend({
  steps: z.array(workflowStepResponseSchema),
});

export type WorkflowStage = z.infer<typeof workflowStageSchema>;
export type WorkflowProfileCreateRequest = z.infer<typeof workflowProfileCreateSchema>;
export type WorkflowProfileVersionRequest = z.infer<typeof workflowProfileVersionSchema>;
export type WorkflowStageResponse = z.infer<typeof workflowStageResponseSchema>;
export type WorkflowProfileResponse = z.infer<typeof workflowProfileResponseSchema>;
export type WorkflowProfileListResponse = z.infer<typeof workflowProfileListResponseSchema>;
export type WorkflowRunStatus = z.infer<typeof workflowRunStatusSchema>;
export type WorkflowStepStatus = z.infer<typeof workflowStepStatusSchema>;
export type WorkflowRunSummaryResponse = z.infer<typeof workflowRunSummaryResponseSchema>;
export type WorkflowRunListResponse = z.infer<typeof workflowRunListResponseSchema>;
export type WorkflowStepResponse = z.infer<typeof workflowStepResponseSchema>;
export type WorkflowRunDetailResponse = z.infer<typeof workflowRunDetailResponseSchema>;
