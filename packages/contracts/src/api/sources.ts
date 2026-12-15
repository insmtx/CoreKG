/** Wire shapes for knowledge sources, sync runs and database source browsing. */

export type SourceType =
  | "file"
  | "web"
  | "database"
  | "business_record"
  | "api"
  | "manual";
export type SyncMode = "manual" | "schedule";
export type SourceStatus = "active" | "disabled" | "deleted";
export type SyncResult = "running" | "succeeded" | "partial" | "failed";

export interface CreateSourceRequest {
  namespace_id?: string;
  /** @deprecated use namespace_id */
  space_id: string;
  source_type: SourceType;
  name: string;
  config: unknown;
  sync_mode?: SyncMode;
  schedule_cron?: string;
}

export interface UpdateSourceRequest {
  name?: string;
  config?: unknown;
  sync_mode?: SyncMode;
  schedule_cron?: string;
  status?: Exclude<SourceStatus, "deleted">;
}

export interface SourceResponse {
  id: string;
  namespace_id?: string;
  /** @deprecated use namespace_id */
  space_id: string;
  source_type: SourceType;
  name: string;
  config: unknown;
  sync_mode: SyncMode;
  schedule_cron: string;
  sync_status: "idle" | "syncing" | "succeeded" | "failed";
  last_sync_at: string | null;
  status: SourceStatus;
  created_at: string;
}

export interface SourceListResponse {
  items: SourceResponse[];
}

export interface SyncRecordResponse {
  id: string;
  source_id: number;
  mode: string;
  result: SyncResult;
  created_count: number;
  updated_count: number;
  deleted_count: number;
  failed_count: number;
  error: string;
  started_at: string;
  finished_at: string | null;
}

export interface SyncStartResponse {
  record: SyncRecordResponse;
  job_id: number;
}

export interface DbTableResponse {
  name: string;
  primary_key: string;
  columns: string[];
}

export interface DbTableListResponse {
  items: DbTableResponse[];
}

export interface DbRowsResponse {
  columns: string[];
  rows: string[][];
  offset: number;
  limit: number;
}
