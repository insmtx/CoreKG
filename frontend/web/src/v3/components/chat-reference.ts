import type { ChatMessageResponse } from '@corekg/contracts'

export type ChatReferenceItem = ChatMessageResponse['references'][number]

export function shortReferenceId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id
}

export function chatReferencePath(namespaceId: string, reference: ChatReferenceItem): string {
  const params = new URLSearchParams()
  if (reference.document_public_id !== undefined && reference.document_public_id !== '') {
    params.set('doc', reference.document_public_id)
  }
  if (
    reference.document_version_public_id !== undefined &&
    reference.document_version_public_id !== ''
  ) {
    params.set('version', reference.document_version_public_id)
  }
  if (reference.passage_public_id !== undefined && reference.passage_public_id !== '') {
    params.set('passage', reference.passage_public_id)
  }
  if (reference.block_id !== '') params.set('block', reference.block_id)
  if (reference.page !== null) params.set('page', String(reference.page))
  return `/namespaces/${encodeURIComponent(namespaceId)}/docs?${params.toString()}`
}

export function referenceHeadingTail(reference: ChatReferenceItem): string {
  if (!Array.isArray(reference.heading_path) || reference.heading_path.length === 0) return ''
  return reference.heading_path[reference.heading_path.length - 1] ?? ''
}
