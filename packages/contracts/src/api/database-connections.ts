import { z } from "zod";

export const DATABASE_DRIVERS = ["postgres", "mysql", "mariadb", "sqlite", "clickhouse"] as const;
export const DATABASE_GRANT_LEVELS = ["read", "ask", "write", "none"] as const;
export const DATABASE_REQUEST_STATUSES = [
  "pending",
  "executing",
  "granted",
  "completed",
  "denied",
  "failed",
  "unknown",
  "unavailable",
] as const;

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const nullableIdentifier = z.string().max(128).regex(/^(?:[A-Za-z_][A-Za-z0-9_]*)?$/);

export const databaseDriverSchema = z.enum(DATABASE_DRIVERS);
export const databaseGrantLevelSchema = z.enum(DATABASE_GRANT_LEVELS);
export const databaseRequestStatusSchema = z.enum(DATABASE_REQUEST_STATUSES);
export const databaseParamSchema = z.union([z.null(), z.boolean(), z.number(), z.string()]);

export const databaseTableSchema = z.object({
  name: identifier,
  primary_key: identifier.optional(),
  key_columns: z.array(identifier).min(1).optional(),
  columns: z.array(identifier).min(1),
  where: z.string().min(1).optional(),
});

export const databaseConnectionCreateSchema = z.object({
  name: z.string().trim().min(1).max(128).optional(),
  driver: databaseDriverSchema,
  dsn_ref: z.string().regex(/^SOURCE_[A-Z0-9_]+$/),
  schema_name: nullableIdentifier.optional(),
  allowed_tables: z.array(databaseTableSchema),
});

export const databaseConnectionUpdateSchema = databaseConnectionCreateSchema.partial();

export const databaseConnectionResponseSchema = z.object({
  id: z.string(),
  namespace_id: z.string(),
  name: z.string(),
  driver: databaseDriverSchema,
  dsn_ref: z.string(),
  schema_name: z.string(),
  allowed_tables: z.array(databaseTableSchema),
  status: z.enum(["active", "disabled", "deleted"]),
  last_test_ok: z.boolean().nullable(),
  last_tested_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const databaseConnectionTestResponseSchema = z.object({
  connection_status: z.enum(["valid", "invalid"]),
  failure_reason: z.string(),
  version: z.string(),
  table_count: z.number().int().nonnegative(),
  tables_truncated: z.boolean(),
  elapsed_ms: z.number().int().nonnegative(),
});

export const databaseQueryResponseSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string().nullable())),
  truncated: z.boolean(),
  row_count: z.number().int().nonnegative(),
  elapsed_ms: z.number().int().nonnegative(),
  affected: z.number().int().nonnegative().optional(),
  record_id: z.string().optional(),
});

export const databaseTableInfoSchema = z.object({ name: z.string() });

export const databaseColumnInfoSchema = z.object({
  name: z.string(),
  data_type: z.string(),
  nullable: z.boolean(),
  primary_key: z.boolean(),
});

export const databaseAccessRequestCreateSchema = z.object({
  namespace_id: z.string().min(1).optional(),
  reason: z.string().trim().min(1).max(1024),
  sql: z.string().max(16384).optional(),
  params: z.array(databaseParamSchema).max(256).optional(),
});

export const databaseRequestResolveSchema = z.object({
  decision: z.enum(["deny", "once", "read"]),
  connection_id: z.string().min(1).optional(),
});

export const databaseRequestResponseSchema = z.object({
  id: z.string(),
  request_kind: z.enum(["access", "execute"]),
  action: z.enum(["query", "execute"]).nullable().optional(),
  api_key: z.object({ id: z.string(), name: z.string() }),
  connection: z.object({ id: z.string(), name: z.string() }).nullable(),
  reason: z.string(),
  sql: z.string(),
  params_text: z.string(),
  status: databaseRequestStatusSchema,
  expires_at: z.string(),
  created_at: z.string(),
  answer: z.unknown().optional(),
});

export const databaseGrantListResponseSchema = z.object({
  default_level: databaseGrantLevelSchema,
  overrides: z.array(
    z.object({
      api_key_id: z.string(),
      api_key_name: z.string(),
      level: databaseGrantLevelSchema,
    }),
  ),
});

export const databaseGrantSetSchema = z.object({
  level: databaseGrantLevelSchema.nullable(),
  request: z.string().min(1).optional(),
});

export const databaseRecordResponseSchema = z.object({
  id: z.string(),
  connection_id: z.string(),
  principal_kind: z.enum(["user", "api_key"]),
  principal_id: z.string(),
  action: z.enum(["schema", "query", "execute"]),
  sql: z.string(),
  sql_complete: z.boolean(),
  parameterized: z.boolean(),
  sql_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  success: z.boolean(),
  error_code: z.string().nullable(),
  row_count: z.number().int().nonnegative(),
  affected_rows: z.number().int().nonnegative().nullable(),
  elapsed_ms: z.number().int().nonnegative(),
  truncated: z.boolean(),
  has_result: z.boolean(),
  created_at: z.string(),
});

export const databaseSavedQuerySchema = z.object({
  id: z.string(),
  connection_id: z.string(),
  sql: z.string(),
  sql_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  created_at: z.string(),
  updated_at: z.string(),
});

export const databaseSavedQueryCreateSchema = z.object({
  sql: z.string().trim().min(1).max(131072),
});

export type DatabaseConnectionResponse = z.infer<typeof databaseConnectionResponseSchema>;
export type DatabaseDriver = (typeof DATABASE_DRIVERS)[number];
export type DatabaseGrantLevel = (typeof DATABASE_GRANT_LEVELS)[number];
export type DatabaseRequestStatus = (typeof DATABASE_REQUEST_STATUSES)[number];
