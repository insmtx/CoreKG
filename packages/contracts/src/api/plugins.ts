import { z } from "zod";

export const pluginKindSchema = z.enum([
  "source",
  "parser",
  "transform",
  "index",
  "publisher",
  "capability",
]);

export interface PluginConfigFieldSchema {
  type: "string" | "number" | "integer" | "boolean" | "array";
  description?: string | undefined;
  enum?: Array<string | number> | undefined;
  items?: PluginConfigFieldSchema | undefined;
  default?: unknown;
  minimum?: number | undefined;
  exclusiveMinimum?: number | undefined;
  maximum?: number | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minItems?: number | undefined;
  pattern?: string | undefined;
}

const fieldSchema: z.ZodType<PluginConfigFieldSchema> = z.lazy(() =>
  z.strictObject({
    type: z.enum(["string", "number", "integer", "boolean", "array"]),
    description: z.string().optional(),
    enum: z.array(z.union([z.string(), z.number()])).optional(),
    items: fieldSchema.optional(),
    default: z.unknown().optional(),
    minimum: z.number().optional(),
    exclusiveMinimum: z.number().optional(),
    maximum: z.number().optional(),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().nonnegative().optional(),
    minItems: z.number().int().nonnegative().optional(),
    pattern: z.string().optional(),
  }),
);

export interface PluginConfigSchema {
  type: "object";
  properties: Record<string, PluginConfigFieldSchema>;
  required?: string[] | undefined;
  additionalProperties?: boolean | undefined;
  unsupported?: boolean | undefined;
}

export const pluginConfigSchemaSchema: z.ZodType<PluginConfigSchema> = z.strictObject({
  type: z.literal("object"),
  properties: z.record(z.string(), fieldSchema),
  required: z.array(z.string()).optional(),
  additionalProperties: z.boolean().optional(),
  unsupported: z.boolean().optional(),
});

export const namespacePluginResponseSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  kinds: z.array(pluginKindSchema),
  enabled: z.boolean(),
  default_enabled: z.boolean(),
  config: z.unknown(),
  config_schema: pluginConfigSchemaSchema,
  resource_types: z.array(z.string()),
  ui: z.object({ entry: z.string().optional(), settings_page: z.string().optional() }).optional(),
});

export const namespacePluginListResponseSchema = z.object({
  items: z.array(namespacePluginResponseSchema),
});

export const namespacePluginUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    config: z.unknown().optional(),
  })
  .refine((v) => v.enabled !== undefined || v.config !== undefined, {
    message: "enabled or config is required",
  });

export type NamespacePluginResponse = z.infer<typeof namespacePluginResponseSchema>;
