import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { numericId, publicIdOf } from '../src/api/v3/legacy-ids'

type Route = {
  method: string
  match: (url: string) => boolean
  body?: unknown
  status?: number
}

function stubFetch(routes: Route[]) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      const route = routes.find(
        (item) => item.method === (init.method ?? 'GET') && item.match(String(url)),
      )
      if (route === undefined) {
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }
      return new Response(route.status === 204 ? null : JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

const document = (id: string, spaceId: string, title: string) => ({
  document: {
    id,
    space_id: spaceId,
    title,
    mime_type: 'text/plain',
    current_version_id: 1,
    status: 'active',
    created_at: '2026-12-04T00:00:00.000Z',
  },
  versions: [],
})

const item = (passage: string, documentId: string) => ({
  passage_public_id: passage,
  document_public_id: documentId,
  document_version_public_id: 'ver_1',
  content: '命中内容',
  content_type: 'text',
  page_start: 4,
  page_end: 4,
  scores: { recall: 0.5, rerank: 0.8, final: 0.8 },
  evidence: [],
})

describe('search commands', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps retrieval items into document search results', async () => {
    const spaceId = numericId('spc_s')
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/retrieval/query',
        body: { mode: 'fast', degraded: [], took_ms: 1, items: [item('pas_1', 'doc_1')] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc_1',
        body: document('doc_1', 'spc_s', 'report.pdf'),
      },
    ])

    const result = (await send('kesearch.ForestSearchDoc', {
      forest_id: spaceId,
      text: '预算',
    })) as any

    expect(result.doc_search_result).toHaveLength(1)
    const hit = result.doc_search_result[0]
    expect(hit.highlighted_file_name).toBe('report.pdf')
    expect(hit.highlighted_description).toBeUndefined()
    expect(hit.highlights[0].highlighted_description).toBe('命中内容')
    expect(publicIdOf(hit.file_id)).toBe('doc_1')
    expect(publicIdOf(hit.forest_id)).toBe('spc_s')
    expect(publicIdOf(hit.id)).toBe('pas_1')

    const request = calls.find((call) => call.url === '/v3/retrieval/query')!
    expect(JSON.parse(String(request.init.body))).toMatchObject({
      space_public_ids: ['spc_s'],
      query: '预算',
    })
  })

  it('returns the all-in-one envelope and keeps unsupported media empty', async () => {
    const spaceId = numericId('spc_all')
    stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/retrieval/query',
        body: { mode: 'fast', degraded: [], took_ms: 1, items: [item('pas_2', 'doc_2')] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc_2',
        body: document('doc_2', 'spc_all', 'all.txt'),
      },
    ])

    const all = (await send('kesearch.ForestSearch', { forest_id: spaceId, text: 'x' })) as any
    expect(all.doc_search_result).toHaveLength(1)
    expect(all.image_search_result).toEqual([])
    expect(all.video_search_result).toEqual([])

    const image = (await send('kesearch.ForestSearchImage', {
      forest_id: spaceId,
      text: 'x',
    })) as any
    expect(image.image_search_result).toEqual([])
  })

  it('searches every space for a global query', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/spaces',
        body: { items: [{ id: 'spc_g1' }, { id: 'spc_g2' }] },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/retrieval/query',
        body: { mode: 'fast', degraded: [], took_ms: 1, items: [] },
      },
    ])

    const result = (await send('kesearch.GlobalSearchDoc', { text: '合同' })) as any

    expect(result.doc_search_result).toEqual([])
  })
})
