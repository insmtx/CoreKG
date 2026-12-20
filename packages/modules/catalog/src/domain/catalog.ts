import type { SensitivityLevel } from "@corekg/permission";

export type { SensitivityLevel };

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
export type CatalogAssetType = (typeof CATALOG_ASSET_TYPES)[number];

export const LINEAGE_RELATIONS = [
  "derived_from",
  "extracted_from",
  "indexed_from",
  "queried_from",
  "saved_from",
  "references",
] as const;
export type LineageRelation = (typeof LINEAGE_RELATIONS)[number];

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
export type DataClass = (typeof DATA_CLASSES)[number];

export const RETENTION_DELETE_MODES = ["soft_then_purge", "tombstone_only"] as const;
export type RetentionDeleteMode = (typeof RETENTION_DELETE_MODES)[number];

export type CatalogAssetStatus = "active" | "archived" | "deleted";

export interface CatalogAsset {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  assetType: CatalogAssetType;
  ownerModule: string;
  ownerKey: string;
  displayName: string | null;
  description: string | null;
  sensitivity: SensitivityLevel;
  retentionClass: DataClass;
  metadata: Record<string, unknown>;
  status: CatalogAssetStatus;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface RetentionPolicyValue {
  dataClass: DataClass;
  retainDays: number;
  deleteMode: RetentionDeleteMode;
  source: "namespace" | "organization" | "platform";
}

/** Design spec §6.2 platform defaults; overrides live in retention_policies. */
export const PLATFORM_RETENTION_DEFAULTS: Record<
  DataClass,
  { retainDays: number; deleteMode: RetentionDeleteMode }
> = {
  generic_file: { retainDays: 3650, deleteMode: "soft_then_purge" },
  media_derivative: { retainDays: 3650, deleteMode: "soft_then_purge" },
  document: { retainDays: 3650, deleteMode: "soft_then_purge" },
  memory_semantic: { retainDays: 3650, deleteMode: "soft_then_purge" },
  memory_procedural: { retainDays: 3650, deleteMode: "soft_then_purge" },
  memory_episodic: { retainDays: 180, deleteMode: "soft_then_purge" },
  memory_summary: { retainDays: 365, deleteMode: "soft_then_purge" },
  memory_shared: { retainDays: 365, deleteMode: "soft_then_purge" },
  query_record: { retainDays: 90, deleteMode: "soft_then_purge" },
  saved_query_result: { retainDays: 365, deleteMode: "soft_then_purge" },
  audit: { retainDays: 1095, deleteMode: "tombstone_only" },
  plugin_file: { retainDays: 365, deleteMode: "soft_then_purge" },
  plugin_record: { retainDays: 365, deleteMode: "soft_then_purge" },
};

export interface LineageGraphNode {
  publicId: string;
  assetType: CatalogAssetType;
  displayName: string | null;
  sensitivity: SensitivityLevel;
  status: CatalogAssetStatus;
}

export interface LineageGraphEdge {
  fromAssetPublicId: string;
  toAssetPublicId: string;
  relation: LineageRelation;
  detail: Record<string, unknown>;
}

export interface LineageGraph {
  rootPublicId: string;
  nodes: LineageGraphNode[];
  edges: LineageGraphEdge[];
}

export function isCatalogAssetType(value: string): value is CatalogAssetType {
  return (CATALOG_ASSET_TYPES as readonly string[]).includes(value);
}

export function isLineageRelation(value: string): value is LineageRelation {
  return (LINEAGE_RELATIONS as readonly string[]).includes(value);
}

export function isDataClass(value: string): value is DataClass {
  return (DATA_CLASSES as readonly string[]).includes(value);
}

export function isRetentionDeleteMode(value: string): value is RetentionDeleteMode {
  return (RETENTION_DELETE_MODES as readonly string[]).includes(value);
}
