import type { AuditLogListResponse } from '@corekg/contracts'
import { fetchBlob, queryOf, rest } from '../client'

export interface AuditLogFilterQuery {
  action?: string
  resource_type?: string
  resource_id?: number
  actor_id?: number
  dept_id?: number
  namespace_id?: number
  from?: string
  to?: string
}

function filterParams(query: AuditLogFilterQuery): Record<string, string | number | undefined> {
  return {
    action: query.action,
    resource_type: query.resource_type,
    resource_id: query.resource_id,
    actor_id: query.actor_id,
    dept_id: query.dept_id,
    namespace_id: query.namespace_id,
    from: query.from,
    to: query.to,
  }
}

export function listAuditLogs(
  query: AuditLogFilterQuery & { cursor?: string; limit?: number } = {},
): Promise<AuditLogListResponse> {
  return rest(
    'GET',
    `/v3/audit-logs${queryOf({
      ...filterParams(query),
      cursor: query.cursor,
      limit: query.limit,
    })}`,
  )
}

export function exportAuditLog(
  query: AuditLogFilterQuery & {
    format?: 'csv' | 'jsonl'
    limit?: number
  } = {},
): Promise<Blob> {
  return fetchBlob(
    `/v3/audit-logs/export${queryOf({
      ...filterParams(query),
      format: query.format,
      limit: query.limit,
    })}`,
  )
}
