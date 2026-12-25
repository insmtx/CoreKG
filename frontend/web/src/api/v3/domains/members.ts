import type { MemberResponse } from '@corekg/contracts'
import { queryOf, rest } from '../client'

export function listMembers(
  query: { limit?: number; cursor?: string; status?: string; department?: string } = {},
): Promise<{ items: MemberResponse[]; nextCursor: string | null }> {
  return rest(
    'GET',
    `/v3/members${queryOf({
      limit: query.limit,
      cursor: query.cursor,
      status: query.status,
      department: query.department,
    })}`,
  )
}
