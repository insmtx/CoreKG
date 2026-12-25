import type {
  DocumentDetailResponse,
  DocumentListResponse,
  DocumentTreeResponse,
  DocumentUploadResponse,
  PreviewUrlResponse,
} from '@corekg/contracts'
import { fetchBlob, multipart, queryOf, rest } from '../client'

const enc = encodeURIComponent

export function listDocuments(
  namespaceId: string,
  query: { q?: string; parent_id?: string; cursor?: string; limit?: number } = {},
): Promise<DocumentListResponse> {
  return rest(
    'GET',
    `/v3/documents${queryOf({
      namespace_id: namespaceId,
      q: query.q,
      parent_id: query.parent_id,
      cursor: query.cursor,
      limit: query.limit,
    })}`,
  )
}

export function getDocument(id: string): Promise<DocumentDetailResponse> {
  return rest('GET', `/v3/documents/${enc(id)}`)
}

export function uploadDocument(
  namespaceId: string,
  file: File,
  options: { title?: string; parent_id?: string } = {},
): Promise<DocumentUploadResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('namespace_id', namespaceId)
  if (options.title !== undefined && options.title !== '') form.append('title', options.title)
  if (options.parent_id !== undefined && options.parent_id !== '') {
    form.append('parent_id', options.parent_id)
  }
  return multipart('/v3/documents', form)
}

export function uploadDocumentVersion(
  id: string,
  file: File,
): Promise<DocumentUploadResponse> {
  const form = new FormData()
  form.append('file', file)
  return multipart(`/v3/documents/${enc(id)}/versions`, form)
}

export function switchCurrentVersion(
  id: string,
  versionNo: number,
): Promise<{ document: DocumentDetailResponse['document']; previous_version_id: number | null }> {
  return rest('POST', `/v3/documents/${enc(id)}/versions/${versionNo}/current`)
}

export function getPreviewUrl(
  id: string,
  versionNo: number,
  expires?: number,
): Promise<PreviewUrlResponse> {
  return rest(
    'GET',
    `/v3/documents/${enc(id)}/versions/${versionNo}/preview-url${queryOf({ expires })}`,
  )
}

export function getDocumentContent(id: string, versionNo: number): Promise<Blob> {
  return fetchBlob(`/v3/documents/${enc(id)}/versions/${versionNo}/content`)
}

export interface DocumentPassageItem {
  public_id: string
  section_no: number
  content: string
  content_type: string
  heading_path?: string[]
  page_start: number | null
  page_end: number | null
}

export function listDocumentPassages(
  id: string,
  query: { version_id?: string; cursor?: string; limit?: number } = {},
): Promise<{ items: DocumentPassageItem[]; next_cursor: string | null }> {
  return rest(
    'GET',
    `/v3/documents/${enc(id)}/passages${queryOf({
      version_id: query.version_id,
      cursor: query.cursor,
      limit: query.limit,
    })}`,
  )
}

export interface DocumentAcl {
  scope: 'company' | 'custom'
  bans: string[]
  allows: string[]
}

export function getDocumentAcl(id: string): Promise<DocumentAcl> {
  return rest('GET', `/v3/documents/${enc(id)}/acl`)
}

export function updateDocumentAcl(
  id: string,
  input: { bans: string[] },
): Promise<DocumentAcl> {
  return rest('PUT', `/v3/documents/${enc(id)}/acl`, input)
}

export function deleteDocument(id: string): Promise<void> {
  return rest('DELETE', `/v3/documents/${enc(id)}`)
}

export function listDocumentTree(namespaceId: string): Promise<DocumentTreeResponse> {
  return rest('GET', `/v3/documents/tree${queryOf({ namespace_id: namespaceId })}`)
}
