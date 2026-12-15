export const SOURCE_TYPES = [
  "file",
  "web",
  "database",
  "business_record",
  "api",
  "manual",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const SYNC_MODES = ["manual", "schedule"] as const;
export type SyncMode = (typeof SYNC_MODES)[number];

export const SOURCE_STATUSES = ["active", "disabled", "deleted"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const SYNC_RESULTS = ["running", "succeeded", "partial", "failed"] as const;
export type SyncResult = (typeof SYNC_RESULTS)[number];

export interface Source {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  sourceType: SourceType;
  name: string;
  config: unknown;
  syncMode: SyncMode;
  scheduleCron: string;
  syncStatus: "idle" | "syncing" | "succeeded" | "failed";
  lastSyncAt: Date | null;
  status: SourceStatus;
  createdAt: Date;
}

export interface SyncRecord {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  sourceId: number;
  jobId: number;
  mode: string;
  startedAt: Date;
  finishedAt: Date | null;
  result: SyncResult;
  createdCount: number;
  updatedCount: number;
  deletedCount: number;
  failedCount: number;
  error: string;
  cursorBefore: unknown;
  cursorAfter: unknown;
}

/** Credentials never live in config: only env-backed `SOURCE_*` refs do. */
export const SOURCE_REF_PATTERN = /^SOURCE_[A-Z0-9_]+$/;

const PLAIN_SECRET_KEYS = new Set([
  "password",
  "secret",
  "token",
  "api_key",
  "apikey",
  "access_key",
  "secret_key",
  "authorization",
  "credential",
]);

export function isAllowedSourceRef(value: string): boolean {
  return SOURCE_REF_PATTERN.test(value);
}

/**
 * Rejects literal credentials anywhere in a nested config and any `*_ref`
 * that could resolve outside `SOURCE_*`.
 */
export function configSecretError(config: unknown): string | undefined {
  if (typeof config !== "object" || config === null) {
    return undefined;
  }
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    const lower = key.toLowerCase();
    if (lower.endsWith("_ref")) {
      if (typeof value !== "string" || !isAllowedSourceRef(value)) {
        return `${key}_must_start_with_SOURCE_`;
      }
      continue;
    }
    if (PLAIN_SECRET_KEYS.has(lower) && typeof value === "string" && value !== "") {
      return `${key}_must_use_a_SOURCE_ref`;
    }
    if (typeof value === "object" && value !== null) {
      const nested = configSecretError(value);
      if (nested !== undefined) {
        return nested;
      }
    }
  }
  return undefined;
}

export function isFullSyncCursor(cursor: unknown): boolean {
  return (
    cursor === null ||
    cursor === undefined ||
    (typeof cursor === "object" && Object.keys(cursor as Record<string, unknown>).length === 0)
  );
}
