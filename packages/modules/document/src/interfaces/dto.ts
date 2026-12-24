import type {
  DocumentResponse,
  DocumentTreeItemResponse,
  DocumentVersionResponse,
} from "@corekg/contracts";
import type { Document, DocumentNode, DocumentVersion } from "../domain/document.js";
import type { DocumentTreeNode } from "../application/ports.js";

export const documentDto = (
  document: Document,
  namespacePublicId: string,
): DocumentResponse => ({
  id: document.publicId,
  namespace_id: namespacePublicId,
  source_id: null,
  title: document.title,
  mime_type: document.mimeType,
  current_version_id: document.currentVersionId,
  status: document.status,
  created_at: document.createdAt.toISOString(),
});

export const versionDto = (version: DocumentVersion): DocumentVersionResponse => ({
  id: version.publicId,
  version_no: version.versionNo,
  content_hash: version.contentHash,
  size: version.size,
  mime_type: version.mimeType,
  content_kind: version.contentKind,
  parse_status: version.parseStatus,
  index_status: version.indexStatus,
  status: version.status,
  parse_error: version.parseError,
  ...(version.pageCount === undefined ? {} : { page_count: version.pageCount }),
  ...(version.chunkCount === undefined ? {} : { chunk_count: version.chunkCount }),
  ...(version.parseDurationMs === undefined
    ? {}
    : { parse_duration_ms: version.parseDurationMs }),
  ...(version.indexDurationMs === undefined
    ? {}
    : { index_duration_ms: version.indexDurationMs }),
  created_at: version.createdAt.toISOString(),
});

export const nodeDto = (
  node: DocumentNode | DocumentTreeNode,
  ids: { parentPublicId: string | null; documentPublicId: string | null },
  tags?: Array<{ id: string; name: string }>,
): DocumentTreeItemResponse => ({
  id: node.publicId,
  parent_id: ids.parentPublicId,
  document_id: ids.documentPublicId,
  name: node.name,
  is_dir: node.isDir,
  sort: node.sort,
  created_at: node.createdAt.toISOString(),
  ...(tags === undefined ? {} : { tags }),
});
