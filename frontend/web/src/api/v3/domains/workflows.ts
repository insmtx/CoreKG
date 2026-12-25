import type {
  WorkflowProfileCreateRequest,
  WorkflowProfileListResponse,
  WorkflowProfilePurpose,
  WorkflowProfileResponse,
  WorkflowRunDetailResponse,
  WorkflowRunListResponse,
  WorkflowRunStatus,
  WorkflowStage,
} from '@corekg/contracts'
import { queryOf, rest } from '../client'

const enc = encodeURIComponent

export function listWorkflows(namespaceId: string): Promise<WorkflowProfileListResponse> {
  return rest('GET', `/v3/processing-profiles${queryOf({ namespace_id: namespaceId })}`)
}

export function getWorkflow(namespaceId: string, id: string): Promise<WorkflowProfileResponse> {
  return rest(
    'GET',
    `/v3/processing-profiles/${enc(id)}${queryOf({ namespace_id: namespaceId })}`,
  )
}

export function createWorkflow(
  input: WorkflowProfileCreateRequest,
): Promise<WorkflowProfileResponse> {
  return rest('POST', '/v3/processing-profiles', input)
}

export function createWorkflowVersion(
  namespaceId: string,
  id: string,
  stages: WorkflowStage[],
  purpose?: WorkflowProfilePurpose,
): Promise<WorkflowProfileResponse> {
  return rest('PUT', `/v3/processing-profiles/${enc(id)}`, {
    namespace_id: namespaceId,
    stages,
    // omit purpose when unchanged so the server preserves the existing value
    ...(purpose === undefined ? {} : { purpose }),
  })
}

export function activateWorkflow(
  namespaceId: string,
  id: string,
): Promise<WorkflowProfileResponse> {
  return rest('POST', `/v3/processing-profiles/${enc(id)}/activate`, {
    namespace_id: namespaceId,
  })
}

export function listPipelineRuns(
  namespaceId: string,
  query: {
    status?: WorkflowRunStatus
    profile_id?: string
    document_id?: string
    limit?: number
    offset?: number
  } = {},
): Promise<WorkflowRunListResponse> {
  return rest(
    'GET',
    `/v3/pipeline-runs${queryOf({
      namespace_id: namespaceId,
      status: query.status,
      profile_id: query.profile_id,
      document_id: query.document_id,
      limit: query.limit,
      offset: query.offset,
    })}`,
  )
}

export function getPipelineRun(
  namespaceId: string,
  id: string,
): Promise<WorkflowRunDetailResponse> {
  return rest(
    'GET',
    `/v3/pipeline-runs/${enc(id)}${queryOf({ namespace_id: namespaceId })}`,
  )
}
