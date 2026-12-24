import { z } from "zod";

export const auditLogResponseSchema = z.object({
  id: z.string(),
  org_id: z.string(),
  dept_id: z.string().nullable(),
  namespace_id: z.string().nullable(),
  actor_id: z.string().nullable(),
  action: z.string(),
  resource_type: z.string(),
  resource_id: z.string().nullable(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  decision: z.unknown().nullable(),
  trace_id: z.string().nullable(),
  created_at: z.string(),
});

export const auditLogListResponseSchema = z.object({
  items: z.array(auditLogResponseSchema),
  next_cursor: z.string().nullable(),
});

export const auditLogListQuerySchema = z.object({
  resource_type: z.string().optional(),
  resource_id: z.coerce.number().int().positive().optional(),
  actor_id: z.coerce.number().int().positive().optional(),
  dept_id: z.coerce.number().int().positive().optional(),
  action: z.string().optional(),
  namespace_id: z.coerce.number().int().positive().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/** Export uses the same filters; `limit` is the maximum number of rows. */
export const auditLogExportQuerySchema = z.object({
  resource_type: z.string().optional(),
  resource_id: z.coerce.number().int().positive().optional(),
  actor_id: z.coerce.number().int().positive().optional(),
  dept_id: z.coerce.number().int().positive().optional(),
  action: z.string().optional(),
  namespace_id: z.coerce.number().int().positive().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  format: z.enum(["csv", "jsonl"]).default("jsonl"),
  limit: z.coerce.number().int().min(1).max(10000).optional(),
});

export type AuditLogResponse = z.infer<typeof auditLogResponseSchema>;
export type AuditLogListResponse = z.infer<typeof auditLogListResponseSchema>;
export type AuditLogListQuery = z.infer<typeof auditLogListQuerySchema>;
export type AuditLogExportQuery = z.infer<typeof auditLogExportQuerySchema>;
