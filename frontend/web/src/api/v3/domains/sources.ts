import type {
  CreateSourceRequest,
  SourceListResponse,
  SourceResponse,
  SyncStartResponse,
} from '@corekg/contracts'
import { rest } from '../client'

const enc = encodeURIComponent

export function listSources(namespaceId: string): Promise<SourceListResponse> {
  return rest('GET', `/v3/sources?namespace_id=${enc(namespaceId)}`)
}

export function createSource(input: CreateSourceRequest): Promise<SourceResponse> {
  return rest('POST', '/v3/sources', input)
}

export function triggerSourceSync(sourceId: string): Promise<SyncStartResponse> {
  return rest('POST', `/v3/sources/${enc(sourceId)}/sync`)
}
