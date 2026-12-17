export const SOURCE_TYPES = [
  "file",
  "web",
  "database",
  "business_record",
  "api",
  "manual",
  "confluence",
  "google_drive",
  "gmail",
  "slack",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** Plugin key a source type is gated on; single source of truth for the manifest keys. */
export function sourcePluginKey(type: SourceType): string {
  return `source.${type}`;
}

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

import {
  SOURCE_REF_PATTERN,
  configSecretError,
  isAllowedSourceRef,
} from "@corekg/framework";

export { SOURCE_REF_PATTERN, configSecretError, isAllowedSourceRef };

export function isFullSyncCursor(cursor: unknown): boolean {
  return (
    cursor === null ||
    cursor === undefined ||
    (typeof cursor === "object" && Object.keys(cursor as Record<string, unknown>).length === 0)
  );
}
