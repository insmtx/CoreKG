import { afterEach, describe, expect, it, vi } from 'vitest'
import { listNamespaceTasks } from '../src/api/v3/domains/tasks'
import { listMembers } from '../src/api/v3/domains/members'
import {
  getDocumentAcl,
  updateDocumentAcl,
} from '../src/api/v3/domains/documents'
import {
  exportAuditLog,
  listAuditLogs,
} from '../src/api/v3/domains/audit'

const calls: Array<{ url: string; init: RequestInit }> = []

function stubFetch(body: unknown = {}) {
  calls.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).includes('/audit-logs/export')) {
        return new Response('id,action\n1,document.delete\n', {
          status: 200,
          headers: { 'content-type': 'text/csv' },
        })
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('management API domains', () => {
  it('lists namespace tasks with filters and cursor', async () => {
    stubFetch({ items: [], next_cursor: null })
    await listNamespaceTasks('ns1', {
      status: 'failed',
      queue: 'parse',
      job_type: 'parse.document',
      cursor: '9',
      limit: 20,
    })
    expect(calls[0]?.url).toBe(
      '/v3/namespaces/ns1/tasks?status=failed&queue=parse&job_type=parse.document&cursor=9&limit=20',
    )
    expect(calls[0]?.init.method).toBe('GET')
  })

  it('lists org members for ACL pickers', async () => {
    stubFetch({ items: [], nextCursor: null })
    await listMembers({ limit: 100, cursor: 'c1' })
    expect(calls[0]?.url).toBe('/v3/members?limit=100&cursor=c1')
    expect(calls[0]?.init.method).toBe('GET')
  })

  it('reads and replaces document ACL bans', async () => {
    stubFetch({ scope: 'custom', bans: ['m1'], allows: [] })
    await getDocumentAcl('doc1')
    expect(calls[0]?.url).toBe('/v3/documents/doc1/acl')
    expect(calls[0]?.init.method).toBe('GET')

    stubFetch({ scope: 'custom', bans: ['m1', 'm2'], allows: [] })
    await updateDocumentAcl('doc1', { bans: ['m1', 'm2'] })
    expect(calls[0]?.url).toBe('/v3/documents/doc1/acl')
    expect(calls[0]?.init.method).toBe('PUT')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ bans: ['m1', 'm2'] }))
  })

  it('queries and exports audit logs', async () => {
    stubFetch({ items: [], next_cursor: null })
    await listAuditLogs({
      action: 'document.delete',
      resource_type: 'document',
      resource_id: 9,
      actor_id: 5,
      namespace_id: 3,
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
      cursor: '11',
      limit: 50,
    })
    expect(calls[0]?.url).toBe(
      '/v3/audit-logs?action=document.delete&resource_type=document&resource_id=9&actor_id=5&namespace_id=3&from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-02T00%3A00%3A00.000Z&cursor=11&limit=50',
    )
    expect(calls[0]?.init.method).toBe('GET')

    stubFetch()
    const blob = await exportAuditLog({
      action: 'document.delete',
      format: 'csv',
      limit: 100,
    })
    expect(calls[0]?.url).toBe(
      '/v3/audit-logs/export?action=document.delete&format=csv&limit=100',
    )
    expect(calls[0]?.init.method).toBe('GET')
    expect(blob.size).toBeGreaterThan(0)
  })
})
