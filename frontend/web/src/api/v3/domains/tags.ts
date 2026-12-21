import type {
  DocumentTagsResponse,
  TagBulkCreateRequest,
  TagBulkCreateResponse,
  TagGroupListResponse,
  TagGroupResponse,
  TagImportPreviewRequest,
  TagImportPreviewResponse,
  TagListResponse,
  TagResponse,
  TagTreeResponse,
} from '@corekg/contracts'
import { multipart, queryOf, rest } from '../client'

const enc = encodeURIComponent

export function listTagGroups(
  namespaceId: string,
  query: { name?: string; limit?: number; offset?: number } = {},
): Promise<TagGroupListResponse> {
  return rest(
    'GET',
    `/v3/tag-groups${queryOf({
      namespace_id: namespaceId,
      name: query.name,
      limit: query.limit,
      offset: query.offset,
    })}`,
  )
}

export function createTagGroup(namespaceId: string, name: string): Promise<TagGroupResponse> {
  return rest('POST', '/v3/tag-groups', { namespace_id: namespaceId, name })
}

export function updateTagGroup(
  namespaceId: string,
  id: string,
  name: string,
): Promise<TagGroupResponse> {
  return rest('PATCH', `/v3/tag-groups/${enc(id)}`, { namespace_id: namespaceId, name })
}

export function deleteTagGroup(namespaceId: string, id: string): Promise<void> {
  return rest('DELETE', `/v3/tag-groups/${enc(id)}${queryOf({ namespace_id: namespaceId })}`)
}

export function listTags(
  namespaceId: string,
  query: { name?: string; group_id?: string; limit?: number; offset?: number } = {},
): Promise<TagListResponse> {
  return rest(
    'GET',
    `/v3/tags${queryOf({
      namespace_id: namespaceId,
      name: query.name,
      group_id: query.group_id,
      limit: query.limit,
      offset: query.offset,
    })}`,
  )
}

export function createTag(
  namespaceId: string,
  input: { name: string; group_id: string },
): Promise<TagResponse> {
  return rest('POST', '/v3/tags', { namespace_id: namespaceId, ...input })
}

export function updateTag(
  namespaceId: string,
  id: string,
  input: { name: string; group_id: string },
): Promise<TagResponse> {
  return rest('PATCH', `/v3/tags/${enc(id)}`, { namespace_id: namespaceId, ...input })
}

export function deleteTag(namespaceId: string, id: string): Promise<void> {
  return rest('DELETE', `/v3/tags/${enc(id)}${queryOf({ namespace_id: namespaceId })}`)
}

export function getTagTree(namespaceId: string): Promise<TagTreeResponse> {
  return rest('GET', `/v3/tags/tree${queryOf({ namespace_id: namespaceId })}`)
}

export function getDocumentTags(documentId: string): Promise<DocumentTagsResponse> {
  return rest('GET', `/v3/documents/${enc(documentId)}/tags`)
}

export function setDocumentTags(
  documentId: string,
  tagIds: string[],
): Promise<DocumentTagsResponse> {
  return rest('PUT', `/v3/documents/${enc(documentId)}/tags`, { tag_ids: tagIds })
}

export function previewTagImport(
  input: TagImportPreviewRequest,
): Promise<TagImportPreviewResponse> {
  return rest('POST', '/v3/tags/import/preview', input)
}

export function previewTagImportFile(
  namespaceId: string,
  file: File,
): Promise<TagImportPreviewResponse> {
  const form = new FormData()
  form.append('namespace_id', namespaceId)
  form.append('file', file)
  return multipart('/v3/tags/import/preview', form)
}

export function bulkCreateTags(
  input: TagBulkCreateRequest,
): Promise<TagBulkCreateResponse> {
  return rest('POST', '/v3/tags/bulk', input)
}
