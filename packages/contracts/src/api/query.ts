import { z } from "zod";
import { SENSITIVITY_LEVELS } from "./catalog.js";

export const QUERY_SOURCE_KINDS = [
  "internal_knowledge",
  "internal_memory",
  "database_connection",
  "object_files",
  "olap",
  "saas_api",
  "plugin",
] as const;

export type QuerySourceKind = (typeof QUERY_SOURCE_KINDS)[number];

/** Cap for the serialized {columns, rows} JSON payload of an explicit save. */
export const QUERY_MAX_RESULT_BYTES = 5 * 1024 * 1024;

const sourceKindSchema = z.enum(QUERY_SOURCE_KINDS);
const capabilitiesSchema = z.record(z.string(), z.unknown());
const rowSchema = z.array(z.union([z.string(), z.null()]));

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).length;

/** External sources store references (endpoint, secret_ref), never plaintext secrets. */
export const querySourceRegisterSchema = z
  .object({
    source_kind: sourceKindSchema,
    owner_module: z.string().min(1).max(64),
    owner_key: z.string().min(1).max(128),
    display_name: z.string().min(1).max(255),
    capabilities: capabilitiesSchema.optional(),
  })
  .strict();

/** Public query source row: public id only, never org/namespace numeric ids. */
export const querySourceResponseSchema = z
  .object({
    id: z.string(),
    source_kind: sourceKindSchema,
    owner_module: z.string(),
    owner_key: z.string(),
    display_name: z.string(),
    capabilities: capabilitiesSchema,
    status: z.enum(["active", "disabled", "archived"]),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

const runTargetSchema = z
  .object({
    source_id: z.string().min(1).max(64),
    query: z.string().max(131_072).optional(),
    params: z.array(z.unknown()).max(256).optional(),
    input: capabilitiesSchema.optional(),
  })
  .strict();

export const queryRunSchema = z
  .object({
    mode: z.enum(["single", "aggregate"]),
    /** Public id of the acting agent; validated against the agents directory. */
    agent_id: z.string().min(1).max(64).optional(),
    targets: z.array(runTargetSchema).min(1).max(8),
  })
  .strict()
  .refine((req) => req.mode !== "single" || req.targets.length === 1, {
    message: "single mode requires exactly one target",
  });

const runItemSchema = z
  .object({
    source_id: z.string(),
    status: z.enum(["succeeded", "failed"]),
    columns: z.array(z.string()).optional(),
    rows: z.array(rowSchema).optional(),
    row_count: z.number().int().nonnegative().optional(),
    bytes_returned: z.number().int().nonnegative().optional(),
    truncated: z.boolean().optional(),
    elapsed_ms: z.number().int().nonnegative().optional(),
    error_code: z.string().optional(),
  })
  .strict();

/** Per-target outcome. Never carries SQL, params or internal ids. */
export const queryRunResponseSchema = z
  .object({
    run_id: z.string(),
    status: z.enum(["succeeded", "failed"]),
    items: z.array(runItemSchema),
    elapsed_ms: z.number().int().nonnegative(),
  })
  .strict();

export const querySaveSchema = z
  .object({
    title: z.string().min(1).max(255),
    columns: z.array(z.string().min(1).max(128)).max(128),
    rows: z.array(rowSchema).max(1000),
    sensitivity: z.enum(SENSITIVITY_LEVELS).optional(),
  })
  .strict()
  .refine((req) => req.rows.every((row) => row.length === req.columns.length), {
    message: "each row must match the column count",
  })
  .refine(
    (req) => utf8Bytes(JSON.stringify({ columns: req.columns, rows: req.rows })) <= QUERY_MAX_RESULT_BYTES,
    { message: "result exceeds 5MiB" },
  );

/** Save receipt: asset id is null when the catalog is not configured; never a file id or URI. */
export const querySaveResponseSchema = z
  .object({
    id: z.string(),
    run_id: z.string(),
    title: z.string(),
    row_count: z.number().int().nonnegative(),
    asset_id: z.string().nullable(),
    created_at: z.string(),
  })
  .strict();

/** Run history: summary fields only, no principal/agent ids and no request content. */
export const queryRunListResponseSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: z.string(),
          run_kind: z.enum(["single", "aggregate"]),
          status: z.enum(["succeeded", "failed"]),
          source_count: z.number().int().nonnegative(),
          row_count: z.number().int().nonnegative(),
          bytes_returned: z.number().int().nonnegative(),
          elapsed_ms: z.number().int().nonnegative(),
          truncated: z.boolean(),
          error_code: z.string().nullable(),
          created_at: z.string(),
        })
        .strict(),
    ),
    limit: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
  })
  .strict();

export type QuerySourceRegisterRequest = z.infer<typeof querySourceRegisterSchema>;
export type QuerySourceResponse = z.infer<typeof querySourceResponseSchema>;
export type QueryRunRequest = z.infer<typeof queryRunSchema>;
export type QueryRunResponse = z.infer<typeof queryRunResponseSchema>;
export type QueryRunItemResponse = z.infer<typeof runItemSchema>;
export type QuerySaveRequest = z.infer<typeof querySaveSchema>;
export type QuerySaveResponse = z.infer<typeof querySaveResponseSchema>;
export type QueryRunListResponse = z.infer<typeof queryRunListResponseSchema>;
