import type {
  QaPairBulkCreateRequest,
  QaPairCreateRequest,
  QaPairImportResponse,
  QaPairListResponse,
  QaPairResponse,
  QaPairSetEnabledRequest,
  QaPairSmartImportPreviewRequest,
  QaPairSmartImportPreviewResponse,
  QaPairUpdateRequest,
} from '@corekg/contracts'
import { multipart, queryOf, rest } from '../client'

const enc = encodeURIComponent

export function listQaPairs(
  namespaceId: string,
  query: { q?: string; limit?: number; offset?: number } = {},
): Promise<QaPairListResponse> {
  return rest(
    'GET',
    `/v3/qa-pairs${queryOf({
      namespace_id: namespaceId,
      q: query.q,
      limit: query.limit,
      offset: query.offset,
    })}`,
  )
}

export function createQaPair(input: QaPairCreateRequest): Promise<QaPairResponse> {
  return rest('POST', '/v3/qa-pairs', input)
}

export function updateQaPair(
  namespaceId: string,
  id: string,
  patch: Omit<QaPairUpdateRequest, 'namespace_id'>,
): Promise<QaPairResponse> {
  return rest('PATCH', `/v3/qa-pairs/${enc(id)}`, {
    namespace_id: namespaceId,
    ...patch,
  })
}

export function deleteQaPair(id: string): Promise<void> {
  return rest('DELETE', `/v3/qa-pairs/${enc(id)}`)
}

export function bulkCreateQaPairs(
  input: QaPairBulkCreateRequest,
): Promise<{ created: number }> {
  return rest('POST', '/v3/qa-pairs/bulk', input)
}

export function setQaPairsEnabled(
  input: QaPairSetEnabledRequest,
): Promise<{ changed: number }> {
  return rest('POST', '/v3/qa-pairs/enabled', input)
}

export function importQaPairs(
  namespaceId: string,
  file: File,
): Promise<QaPairImportResponse> {
  const form = new FormData()
  form.append('namespace_id', namespaceId)
  form.append('file', file)
  return multipart('/v3/qa-pairs/import', form)
}

export function previewQaImport(
  input: QaPairSmartImportPreviewRequest,
): Promise<QaPairSmartImportPreviewResponse> {
  return rest('POST', '/v3/qa-pairs/import/preview', input)
}

export function previewQaImportFile(
  namespaceId: string,
  file: File,
): Promise<QaPairSmartImportPreviewResponse> {
  const form = new FormData()
  form.append('namespace_id', namespaceId)
  form.append('file', file)
  return multipart('/v3/qa-pairs/import/preview', form)
}
