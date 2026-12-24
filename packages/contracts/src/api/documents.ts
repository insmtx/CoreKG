/** Wire shapes shared with the web client for documents, versions and the tree. */

export type DocumentStatus = "active" | "deleted";
export type ParseStatus = "uploaded" | "parsing" | "parsed" | "failed";
export type IndexStatus = "pending" | "indexing" | "indexed" | "failed";
export type VersionStatus = "active" | "superseded" | "invalid";
export type ContentKind = "text" | "excel";

export interface DocumentResponse {
  id: string;
  namespace_id: string;
  source_id: string | null;
  title: string;
  mime_type: string;
  current_version_id: number | null;
  status: DocumentStatus;
  created_at: string;
}

export interface DocumentVersionResponse {
  id: string;
  version_no: number;
  content_hash: string;
  size: number;
  mime_type: string;
  content_kind: ContentKind;
  parse_status: ParseStatus;
  index_status: IndexStatus;
  status: VersionStatus;
  parse_error: string;
  page_count?: number;
  chunk_count?: number;
  parse_duration_ms?: number;
  index_duration_ms?: number;
  created_at: string;
}

export interface DocumentUploadResponse {
  document: DocumentResponse;
  version: DocumentVersionResponse;
  parse_status: ParseStatus;
  task_id?: string;
}

export interface DocumentDetailResponse {
  document: DocumentResponse;
  versions: DocumentVersionResponse[];
}

export interface DocumentTreeItemResponse {
  id: string;
  parent_id: string | null;
  document_id: string | null;
  name: string;
  is_dir: boolean;
  sort: number;
  created_at: string;
  /** Attached knowledge tags; absent where tags are not wired. */
  tags?: Array<{ id: string; name: string }>;
}

export interface DocumentListResponse {
  items: DocumentResponse[];
  next_cursor: string | null;
}

export interface DocumentTreeResponse {
  items: DocumentTreeItemResponse[];
}

export interface PreviewUrlResponse {
  url: string;
  expires_in: number;
}
