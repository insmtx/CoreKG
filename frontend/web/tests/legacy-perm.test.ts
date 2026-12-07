import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { UnsupportedCommandError } from '../src/api/v3/legacy'
import { numericId } from '../src/api/v3/legacy-ids'

type Call = { method: string; url: string; body?: unknown }

function stubFetch(calls: Call[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        method: init.method ?? 'GET',
        url: String(url),
        ...(init.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
      })
      const body = String(url).endsWith('/acl')
        ? { scope: 'custom', bans: ['emp_a'], allows: [] }
        : {}
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

describe('resource permission commands', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads bans as numeric legacy ids', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    const fileId = numericId('doc_a')

    const result = (await send('forest.GetResourcePerm', {
      resource_id: fileId,
      resource_type: 'forest_file',
    })) as any

    expect(calls[0]).toMatchObject({ method: 'GET', url: '/v3/documents/doc_a/acl' })
    expect(result.access_result.BanList).toEqual([numericId('emp_a')])
    expect(result.access_result.ScopeType).toBe('custom')
  })

  it('writes bans as member public ids', async () => {
    const calls: Call[] = []
    stubFetch(calls)

    await send('forest.SetResourcePerm', {
      resource_id: numericId('doc_a'),
      resource_type: 'forest_file',
      ban_list: [numericId('emp_a')],
    })

    expect(calls[0]).toMatchObject({
      method: 'PUT',
      url: '/v3/documents/doc_a/acl',
      body: { bans: ['emp_a'] },
    })
  })

  it('rejects non-document resources', async () => {
    stubFetch([])
    await expect(
      send('forest.GetResourcePerm', {
        resource_id: numericId('doc_a'),
        resource_type: 'forest',
      }),
    ).rejects.toBeInstanceOf(UnsupportedCommandError)
  })
})
