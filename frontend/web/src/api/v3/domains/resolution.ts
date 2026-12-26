import type {
  EntityMergeRequest,
  EntityOperationDetail,
  EntityOperationList,
  EntityOperationResultDto,
  EntityOperationRevertRequest,
  EntityOperationRevertResult,
  EntitySplitRequest,
  ResolutionCandidateList,
  ResolutionCandidateStatusDto,
  ResolutionGenerateResponse,
  ResolutionMergeRequest,
} from '@corekg/contracts'
import { queryOf, rest } from '../client'

/** Disambiguation candidates of one knowledge space; default filter is proposed. */
export function listResolutionCandidates(
  namespaceId: string,
  query: { status?: ResolutionCandidateStatusDto; limit?: number } = {},
): Promise<ResolutionCandidateList> {
  return rest(
    'GET',
    `/v3/resolutions/candidates${queryOf({
      namespace_id: namespaceId,
      status: query.status,
      limit: query.limit,
    })}`,
  )
}

export function generateResolutions(
  graphId: string,
  force = false,
): Promise<ResolutionGenerateResponse> {
  return rest('POST', `/v3/graphs/${encodeURIComponent(graphId)}/resolutions/generate`, { force })
}

/** Merge a candidate; a conflict retry resends with a NEW idempotency key. */
export function mergeResolutionCandidate(
  candidateId: string,
  body: ResolutionMergeRequest,
): Promise<EntityOperationResultDto> {
  return rest('POST', `/v3/resolutions/${encodeURIComponent(candidateId)}/merge`, body)
}

export function rejectResolutionCandidate(
  candidateId: string,
  reason: string,
): Promise<{ ok: boolean }> {
  return rest('POST', `/v3/resolutions/${encodeURIComponent(candidateId)}/reject`, { reason })
}

/** Manual merge of one entity into another (`into` stays canonical). */
export function mergeEntity(entityId: string, body: EntityMergeRequest): Promise<EntityOperationResultDto> {
  return rest('POST', `/v3/entities/${encodeURIComponent(entityId)}/merge`, body)
}

export function splitEntity(entityId: string, body: EntitySplitRequest): Promise<EntityOperationResultDto> {
  return rest('POST', `/v3/entities/${encodeURIComponent(entityId)}/split`, body)
}

/** Read-only operation history; filters are pushed to the backend. */
export function listEntityOperations(
  namespaceId: string,
  query: { entity_id?: string; limit?: number } = {},
): Promise<EntityOperationList> {
  return rest(
    'GET',
    `/v3/entity-operations${queryOf({
      namespace_id: namespaceId,
      entity_id: query.entity_id,
      limit: query.limit,
    })}`,
  )
}

export function getEntityOperation(operationId: string): Promise<EntityOperationDetail> {
  return rest('GET', `/v3/entity-operations/${encodeURIComponent(operationId)}`)
}

/** Conditional revert; partial-success retries use a NEW idempotency key. */
export function revertEntityOperation(
  operationId: string,
  body: EntityOperationRevertRequest,
): Promise<EntityOperationRevertResult> {
  return rest('POST', `/v3/entity-operations/${encodeURIComponent(operationId)}/revert`, body)
}
