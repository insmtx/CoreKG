import { z } from "zod";

export const TASK_STATUSES = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "retrying",
  "dead_letter",
  "canceled",
] as const;

export const taskStatusSchema = z.enum(TASK_STATUSES);

export const taskSummarySchema = z.object({
  id: z.string(),
  namespace_id: z.string(),
  queue: z.string(),
  job_type: z.string(),
  status: taskStatusSchema,
  priority: z.number().int(),
  attempts: z.number().int(),
  max_attempts: z.number().int(),
  progress: z.number().int(),
  last_error: z.string(),
  trace_id: z.string(),
  available_at: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  finished_at: z.string().nullable(),
  dead_letter_at: z.string().nullable(),
  cancel_requested: z.boolean(),
});

export const taskListQuerySchema = z.object({
  status: taskStatusSchema.optional(),
  queue: z.string().min(1).max(100).optional(),
  job_type: z.string().min(1).max(100).optional(),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const taskListResponseSchema = z.object({
  items: z.array(taskSummarySchema),
  next_cursor: z.string().nullable(),
});

export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type TaskSummary = z.infer<typeof taskSummarySchema>;
export type TaskListQuery = z.infer<typeof taskListQuerySchema>;
export type TaskListResponse = z.infer<typeof taskListResponseSchema>;
