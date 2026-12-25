import { z } from "zod";

export const DATABASE_DRIVERS = ["postgres", "mysql", "mariadb", "clickhouse"] as const;

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const nullableIdentifier = z.string().max(128).regex(/^(?:[A-Za-z_][A-Za-z0-9_]*)?$/);

export const databaseDriverSchema = z.enum(DATABASE_DRIVERS);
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

export const databaseConnectionAuthorizationStatusSchema = z.enum([
  "active",
  "disabled",
  "revoked",
]);

export const databaseConnectionAuthorizationResponseSchema = z.object({
  id: z.string(),
  connection_id: z.string(),
  namespace_id: z.string(),
  status: databaseConnectionAuthorizationStatusSchema,
  created_at: z.string(),
  updated_at: z.string(),
});

export const databaseConnectionAuthorizationGrantSchema = z.object({
  namespace_id: z.string().trim().min(1).max(64),
});

export const databaseConnectionAuthorizationUpdateSchema = z.object({
  status: z.enum(["active", "disabled"]),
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
});

export const databaseTableInfoSchema = z.object({ name: z.string() });

export const databaseColumnInfoSchema = z.object({
  name: z.string(),
  data_type: z.string(),
  nullable: z.boolean(),
  primary_key: z.boolean(),
});

export const databaseRecordResponseSchema = z.object({
  id: z.string(),
  connection_id: z.string(),
  principal_kind: z.enum(["user", "api_key"]),
  principal_id: z.string(),
  action: z.enum(["schema", "query"]),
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
export type DatabaseConnectionAuthorizationResponse = z.infer<
  typeof databaseConnectionAuthorizationResponseSchema
>;
export type DatabaseConnectionAuthorizationStatus = z.infer<
  typeof databaseConnectionAuthorizationStatusSchema
>;
export type DatabaseDriver = (typeof DATABASE_DRIVERS)[number];
