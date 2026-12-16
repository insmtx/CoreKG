import { z } from "zod";

export const databaseTableSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  primary_key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  columns: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).min(1),
  where: z.string().min(1).optional(),
});

export const databaseConnectionCreateSchema = z.object({
  name: z.string().trim().min(1).max(128),
  driver: z.enum(["postgres", "mysql"]),
  dsn_ref: z.string().regex(/^SOURCE_[A-Z0-9_]+$/),
  schema_name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(128),
  allowed_tables: z.array(databaseTableSchema).min(1),
});

export const databaseConnectionUpdateSchema = databaseConnectionCreateSchema.partial();

export const databaseConnectionResponseSchema = z.object({
  id: z.string(),
  namespace_id: z.string(),
  name: z.string(),
  driver: z.enum(["postgres", "mysql"]),
  dsn_ref: z.string(),
  schema_name: z.string(),
  allowed_tables: z.array(databaseTableSchema),
  status: z.enum(["active", "disabled", "deleted"]),
  created_at: z.string(),
  updated_at: z.string(),
});

export const databaseConnectionTestResponseSchema = z.object({
  connection_status: z.enum(["valid", "invalid"]),
  failure_reason: z.string(),
});

export const databaseQueryResponseSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  truncated: z.boolean(),
  row_count: z.number().int().nonnegative(),
  elapsed_ms: z.number().int().nonnegative(),
});

export type DatabaseConnectionResponse = z.infer<typeof databaseConnectionResponseSchema>;
