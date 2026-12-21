import { AppError } from "@corekg/framework";

/** Plugin JSON storage limits and rows (design §9, plan 3). */

export const PLUGIN_DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
export const PLUGIN_DEFAULT_MAX_RECORDS = 10_000;
export const MAX_RECORD_BYTES = 64 * 1024;
export const COLLECTION_INDEXED_FIELDS_MAX = 16;

export const PLUGIN_COLLECTION_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const PLUGIN_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export type PluginStorageStatus = "active" | "deleted";

/** Row of `plugin_collections`; null quotas inherit the namespace plugin quota. */
export interface PluginCollection {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  name: string;
  indexedFields: string[];
  quotaRecords: number | null;
  quotaBytes: number | null;
  status: PluginStorageStatus;
  createdAt: Date;
  updatedAt: Date;
}

/** Row of `plugin_records`; `data` is the document, indexed keys are declared fields. */
export interface PluginRecord {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  collectionId: number;
  data: Record<string, unknown>;
  status: PluginStorageStatus;
  createdAt: Date;
  updatedAt: Date;
}

/** Row of `plugin_storage_quotas`: per namespace+plugin effective ceilings. */
export interface PluginQuota {
  id: number;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  maxBytes: number;
  maxRecords: number;
  status: "active";
  createdAt: Date;
  updatedAt: Date;
}

/** Entry of `plugin_services.capabilities.query_source` (snake_case: crosses HTTP). */
export interface QuerySourceCapability {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
  limits?: { max_rows?: number; timeout_ms?: number; max_bytes?: number };
}

/** Validates declared indexed fields: pattern, uniqueness, bound; keeps order. */
export function validateIndexedFields(fields: unknown): string[] {
  if (!Array.isArray(fields)) {
    throw new AppError("invalid_argument", 400, "indexed_fields must be an array");
  }
  if (fields.length > COLLECTION_INDEXED_FIELDS_MAX) {
    throw new AppError(
      "invalid_argument",
      400,
      `indexed_fields supports at most ${COLLECTION_INDEXED_FIELDS_MAX} entries`,
    );
  }
  const validated: string[] = [];
  for (const field of fields as unknown[]) {
    if (typeof field !== "string" || !PLUGIN_FIELD_RE.test(field)) {
      throw new AppError(
        "invalid_argument",
        400,
        `invalid indexed field: ${String(field).slice(0, 80)}`,
      );
    }
    if (validated.includes(field)) {
      throw new AppError("invalid_argument", 400, `duplicate indexed field: ${field}`);
    }
    validated.push(field);
  }
  return validated;
}
