import type { ChatMessageResponse } from '@corekg/contracts'

export type ChatReferenceItem = ChatMessageResponse['references'][number]
type PassageReference = Extract<ChatReferenceItem, { kind: 'passage' }>
type QaReference = Extract<ChatReferenceItem, { kind: 'qa' }>

export function shortReferenceId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id
}

export function chatReferencePath(namespaceId: string, reference: PassageReference): string {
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

export function qaReferencePath(
  namespaceId: string,
  reference: QaReference,
): string | undefined {
  const documentId = reference.source_document_public_id ?? ''
  if (documentId === '') return undefined
  const sheetId = reference.source_sheet_public_id ?? ''
  if (sheetId !== '') {
    const params = new URLSearchParams()
    params.set('document', documentId)
    params.set('sheet', sheetId)
    if (reference.source_row !== undefined) params.set('row', String(reference.source_row))
    return `/namespaces/${encodeURIComponent(namespaceId)}/excel?${params.toString()}`
  }
  const params = new URLSearchParams()
  params.set('doc', documentId)
  return `/namespaces/${encodeURIComponent(namespaceId)}/docs?${params.toString()}`
}

export function referenceHeadingTail(reference: ChatReferenceItem): string {
  if (reference.kind !== 'passage') return ''
  const headingPath = reference.heading_path
  if (!Array.isArray(headingPath) || headingPath.length === 0) return ''
  return headingPath[headingPath.length - 1] ?? ''
}
