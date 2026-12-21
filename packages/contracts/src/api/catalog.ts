import { z } from "zod";

export const CATALOG_ASSET_TYPES = [
  "document",
  "external_table",
  "plugin_collection",
  "file_bundle",
  "corpus",
  "memory_space",
  "query_source",
  "saved_query_result",
] as const;

export const LINEAGE_RELATIONS = [
  "derived_from",
  "extracted_from",
  "indexed_from",
  "queried_from",
  "saved_from",
  "references",
] as const;

export const DATA_CLASSES = [
  "generic_file",
  "document",
  "memory_episodic",
  "memory_semantic",
  "memory_procedural",
  "memory_summary",
  "memory_shared",
  "query_record",
  "audit",
  "plugin_file",
  "plugin_record",
  "media_derivative",
  "saved_query_result",
] as const;

export const RETENTION_DELETE_MODES = ["soft_then_purge", "tombstone_only"] as const;

export const SENSITIVITY_LEVELS = ["public", "internal", "confidential", "restricted"] as const;

export type CatalogAssetType = (typeof CATALOG_ASSET_TYPES)[number];
export type DataClass = (typeof DATA_CLASSES)[number];
export type RetentionDeleteMode = (typeof RETENTION_DELETE_MODES)[number];
export type SensitivityLevel = (typeof SENSITIVITY_LEVELS)[number];

const assetTypeSchema = z.enum(CATALOG_ASSET_TYPES);
const sensitivitySchema = z.enum(SENSITIVITY_LEVELS);
const statusSchema = z.enum(["active", "archived", "deleted"]);

export const catalogAssetListQuerySchema = z.object({
  namespace_id: z.string().min(1).optional(),
  type: assetTypeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

/** Public-facing asset row: public ids only, never storage_uri or numeric ids. */
export const catalogAssetResponseSchema = z.object({
  id: z.string(),
  namespace_id: z.string().nullable(),
  asset_type: assetTypeSchema,
  owner_module: z.string(),
  owner_key: z.string(),
  display_name: z.string().nullable(),
  description: z.string().nullable(),
  sensitivity: sensitivitySchema,
  retention_class: z.enum(DATA_CLASSES),
  status: statusSchema,
  created_at: z.string(),
  updated_at: z.string(),
});

export const catalogLineageResponseSchema = z.object({
  root_id: z.string(),
  nodes: z.array(
    z.object({
      id: z.string(),
      asset_type: assetTypeSchema,
      display_name: z.string().nullable(),
      sensitivity: sensitivitySchema,
      status: statusSchema,
    }),
  ),
  edges: z.array(
    z.object({
      from_asset_id: z.string(),
      to_asset_id: z.string(),
      relation: z.enum(LINEAGE_RELATIONS),
      detail: z.record(z.string(), z.unknown()),
    }),
  ),
});

export const retentionPolicyResponseSchema = z.object({
  data_class: z.enum(DATA_CLASSES),
  retain_days: z.number().int(),
  delete_mode: z.enum(RETENTION_DELETE_MODES),
  source: z.enum(["namespace", "organization", "platform"]),
});

export const retentionPolicyUpdateSchema = z.object({
  data_class: z.enum(DATA_CLASSES),
  retain_days: z.number().int().positive(),
  delete_mode: z.enum(["soft_then_purge", "tombstone_only"]),
});

export type CatalogAssetListQuery = z.infer<typeof catalogAssetListQuerySchema>;
export type CatalogAssetResponse = z.infer<typeof catalogAssetResponseSchema>;
export type CatalogLineageResponse = z.infer<typeof catalogLineageResponseSchema>;
export type RetentionPolicyResponse = z.infer<typeof retentionPolicyResponseSchema>;
export type RetentionPolicyUpdate = z.infer<typeof retentionPolicyUpdateSchema>;
