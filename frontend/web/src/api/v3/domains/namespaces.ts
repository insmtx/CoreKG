import type {
  NamespaceCreateRequest,
  NamespaceResponse,
  NamespaceUpdateRequest,
} from '@corekg/contracts'
import { rest } from '../client'

export type Namespace = NamespaceResponse

export interface NamespaceAcl {
  public_scope: 'company' | 'custom'
  manager_ids: string[]
  scope_ids: string[]
}

export interface NamespaceSourceRow {
  id: string
  namespace_id?: string
  source_type: string
  name: string
  status: string
}

export interface NamespaceDocumentNode {
  id: string
  parent_id: string | null
  document_id: string | null
  name: string
  is_dir: boolean
  sort?: number
  created_at?: string
}

function namespacePath(id: string): string {
  return `/v3/namespaces/${encodeURIComponent(id)}`
}

export function listNamespaces(): Promise<{ items: Namespace[]; nextCursor?: string | null }> {
  return rest('GET', '/v3/namespaces')
}

export function getNamespace(id: string): Promise<Namespace> {
  return rest('GET', namespacePath(id))
}

export function createNamespace(input: NamespaceCreateRequest): Promise<Namespace> {
  const body: Record<string, unknown> = { name: input.name }
  if (input.description !== undefined && input.description !== '') {
    body.description = input.description
  }
  return rest('POST', '/v3/namespaces', body)
}

export function updateNamespace(
  id: string,
  input: NamespaceUpdateRequest,
): Promise<Namespace> {
  const body: Record<string, unknown> = {}
  if (input.name !== undefined) body.name = input.name
  if (input.description !== undefined) body.description = input.description
  return rest('PATCH', namespacePath(id), body)
}

export function deleteNamespace(id: string): Promise<void> {
  return rest<void>('DELETE', namespacePath(id))
}

export function getNamespaceAcl(id: string): Promise<NamespaceAcl> {
  return rest('GET', `${namespacePath(id)}/acl`)
}

export function updateNamespaceAcl(id: string, input: NamespaceAcl): Promise<NamespaceAcl> {
  return rest('PUT', `${namespacePath(id)}/acl`, input)
}

export function listNamespaceSources(
  namespaceId: string,
): Promise<{ items: NamespaceSourceRow[] }> {
  return rest('GET', `/v3/sources?namespace_id=${encodeURIComponent(namespaceId)}`)
}

export function listNamespaceDocuments(
  namespaceId: string,
): Promise<{ items: NamespaceDocumentNode[] }> {
  return rest(
    'GET',
    `/v3/documents/tree?namespace_id=${encodeURIComponent(namespaceId)}`,
  )
}
