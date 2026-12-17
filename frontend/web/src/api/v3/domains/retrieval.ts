import type { RetrievalQueryRequest, RetrievalQueryResponse } from '@corekg/contracts'
import { rest } from '../client'

export function queryRetrieval(input: RetrievalQueryRequest): Promise<RetrievalQueryResponse> {
  return rest('POST', '/v3/retrieval/query', input)
}
