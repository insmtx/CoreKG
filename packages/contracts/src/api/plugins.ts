import { z } from "zod";

export const pluginKindSchema = z.enum([
  "source",
  "parser",
  "transform",
  "index",
  "publisher",
  "capability",
]);

export const namespacePluginResponseSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  kinds: z.array(pluginKindSchema),
  enabled: z.boolean(),
  default_enabled: z.boolean(),
  config: z.unknown(),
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
