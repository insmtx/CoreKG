import type { TaskListQuery, TaskListResponse } from '@corekg/contracts'
import { queryOf, rest } from '../client'

export function listNamespaceTasks(
  namespaceId: string,
  query: TaskListQuery = {},
): Promise<TaskListResponse> {
  return rest(
    'GET',
    `/v3/namespaces/${encodeURIComponent(namespaceId)}/tasks${queryOf({
      status: query.status,
      queue: query.queue,
      job_type: query.job_type,
      cursor: query.cursor,
      limit: query.limit,
    })}`,
  )
}
