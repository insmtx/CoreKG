import { z } from "zod";
import { storageFileListResponseSchema, storageFileResponseSchema } from "./storage.js";

export const PLUGIN_RUNTIME_SCOPES = [
  "storage:read",
  "storage:write",
  "query:register",
  "query:execute",
] as const;

export type PluginRuntimeScope = (typeof PLUGIN_RUNTIME_SCOPES)[number];

export const pluginRuntimeScopeSchema = z.enum(PLUGIN_RUNTIME_SCOPES);

const fieldNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);

/** http(s) only, no embedded credentials, bounded like a URL column input. */
const endpointSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, { message: "endpoint must be an http(s) URL without credentials" });

/** POST /v3/namespaces/:ns/plugins/:key/service body. */
export const pluginServiceRegisterSchema = z.strictObject({
  endpoint: endpointSchema,
  plugin_version: z.string().min(1).max(64),
  capabilities: z.record(z.string(), z.unknown()).optional(),
});

/** POST .../service/tokens body. */
export const pluginTokenIssueSchema = z
  .strictObject({
    scopes: z.array(pluginRuntimeScopeSchema).min(1).max(PLUGIN_RUNTIME_SCOPES.length),
    expires_in_days: z.number().int().min(1).max(365).optional(),
    rotate: z.boolean().optional(),
  })
  .refine((body) => new Set(body.scopes).size === body.scopes.length, {
    message: "scopes must be unique",
  });

/** Plaintext token appears exactly once, in this response. */
export const pluginTokenIssueResponseSchema = z.strictObject({
  token: z.string().min(1),
  token_id: z.string().min(1),
  expires_at: z.iso.datetime(),
  scopes: z.array(pluginRuntimeScopeSchema),
});

export const pluginCollectionCreateSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  indexed_fields: z
    .array(fieldNameSchema)
    .max(16)
    .refine((fields) => new Set(fields).size === fields.length, {
      message: "indexed_fields must be unique",
    }),
  quota_records: z.number().int().positive().optional(),
  quota_bytes: z.number().int().positive().optional(),
});

/** Public collection row: effective quotas, no internal ids or plugin key. */
export const pluginCollectionResponseSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  indexed_fields: z.array(fieldNameSchema),
  quota_records: z.number().int().positive(),
  quota_bytes: z.number().int().positive(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const pluginCollectionListResponseSchema = z.object({
  items: z.array(pluginCollectionResponseSchema),
});

export const pluginRecordWriteSchema = z.strictObject({
  data: z.record(z.string(), z.unknown()),
});

export const pluginRecordResponseSchema = z.strictObject({
  id: z.string(),
  collection_id: z.string(),
  data: z.record(z.string(), z.unknown()),
  created_at: z.string(),
  updated_at: z.string(),
});

export const pluginRecordQuerySchema = z.strictObject({
  where: z
    .array(
      z.strictObject({
        field: fieldNameSchema,
        op: z.enum(["eq", "gte", "lte"]),
        value: z.unknown(),
      }),
    )
    .max(16)
    .optional(),
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).default(0),
});

export const pluginRecordQueryResponseSchema = z.object({
  items: z.array(pluginRecordResponseSchema),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
  next_offset: z.number().int().min(0).nullable(),
});

/** Plugin files share the public storage file shape; the object locator never crosses. */
export const pluginFileResponseSchema = storageFileResponseSchema;
export const pluginFileListResponseSchema = storageFileListResponseSchema;

export const pluginQuerySourceCapabilitySchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{0,63}$/),
  description: z.string().max(1024).optional(),
  input_schema: z.record(z.string(), z.unknown()),
  limits: z
    .strictObject({
      max_rows: z.number().int().min(1).max(10000).optional(),
      timeout_ms: z.number().int().min(100).max(120000).optional(),
      max_bytes: z.number().int().min(1).max(10485760).optional(),
    })
    .optional(),
});

export const pluginQuerySourceListResponseSchema = z.object({
  items: z.array(pluginQuerySourceCapabilitySchema),
});

export const pluginDeletedResponseSchema = z.strictObject({
  id: z.string(),
  deleted: z.literal(true),
});

export const pluginQuerySourceRemovedResponseSchema = z.strictObject({
  removed: z.literal(true),
});

export type PluginServiceRegisterRequest = z.infer<typeof pluginServiceRegisterSchema>;
export type PluginTokenIssueRequest = z.infer<typeof pluginTokenIssueSchema>;
export type PluginTokenIssueResponse = z.infer<typeof pluginTokenIssueResponseSchema>;
export type PluginCollectionCreateRequest = z.infer<typeof pluginCollectionCreateSchema>;
export type PluginCollectionResponse = z.infer<typeof pluginCollectionResponseSchema>;
export type PluginCollectionListResponse = z.infer<typeof pluginCollectionListResponseSchema>;
export type PluginRecordWriteRequest = z.infer<typeof pluginRecordWriteSchema>;
export type PluginRecordResponse = z.infer<typeof pluginRecordResponseSchema>;
export type PluginRecordQueryRequest = z.infer<typeof pluginRecordQuerySchema>;
export type PluginRecordQueryResponse = z.infer<typeof pluginRecordQueryResponseSchema>;
export type PluginFileResponse = z.infer<typeof pluginFileResponseSchema>;
export type PluginFileListResponse = z.infer<typeof pluginFileListResponseSchema>;
export type PluginQuerySourceCapability = z.infer<typeof pluginQuerySourceCapabilitySchema>;
export type PluginQuerySourceListResponse = z.infer<typeof pluginQuerySourceListResponseSchema>;
export type PluginDeletedResponse = z.infer<typeof pluginDeletedResponseSchema>;
export type PluginQuerySourceRemovedResponse = z.infer<typeof pluginQuerySourceRemovedResponseSchema>;
