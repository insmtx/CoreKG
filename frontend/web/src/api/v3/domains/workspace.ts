import { rest } from '../client'

interface WorkspaceSummary {
  id: string
  name: string
  status: string
}

let pending: Promise<string> | undefined

/**
 * V3 requires every space to live in a workspace, while V2 has no such level.
 * Reuse the first workspace and create one on first use.
 */
export function ensureDefaultWorkspace(): Promise<string> {
  pending ??= (async () => {
    const listed = await rest<{ items: WorkspaceSummary[] }>('GET', '/v3/workspaces')
    const existing = listed.items[0]
    if (existing !== undefined) {
      return existing.id
    }
    const created = await rest<WorkspaceSummary>('POST', '/v3/workspaces', {
      name: '默认空间',
    })
    return created.id
  })().catch((error) => {
    // A failed lookup must not poison every later call.
    pending = undefined
    throw error
  })
  return pending
}
