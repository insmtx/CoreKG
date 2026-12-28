import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  exportGraph,
  fetchSubgraph,
  findPaths,
  previewBulk,
  runBulk,
  updateNode,
  updateRelation,
} from '../src/api/v3/domains/graph'

const calls: Array<{ url: string; init: RequestInit }> = []

function stubFetch(body: unknown = {}, options: { blob?: boolean } = {}) {
  calls.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(options.blob ? 'a,b\n1,2' : JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': options.blob ? 'text/csv' : 'application/json' },
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('graph explore API wrappers (task 3.2)', () => {
  it('findPaths posts the full paths request', async () => {
    stubFetch({ paths: [], truncated: false })
    const result = await findPaths('g1', {
      from: 'ent1',
      to: 'ent2',
      max_depth: 4,
      limit: 10,
      direction: 'out',
      edge_type_id: 7,
      as_of: '2026-12-01T23:59:59.999Z',
    })
    expect(result).toEqual({ paths: [], truncated: false })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/paths')
    expect(calls[0]?.init.method).toBe('POST')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      from: 'ent1',
      to: 'ent2',
      max_depth: 4,
      limit: 10,
      direction: 'out',
      edge_type_id: 7,
      as_of: '2026-12-01T23:59:59.999Z',
    })
  })

  it('fetchSubgraph posts start ids, depth and filters', async () => {
    stubFetch({ nodes: [], edges: [], truncated: true })
    const result = await fetchSubgraph('g1', {
      start_ids: ['ent1', 'ent2'],
      depth: 2,
      direction: 'both',
      tag_ids: [10],
      limit: 300,
    })
    expect(result.truncated).toBe(true)
    expect(calls[0]?.url).toBe('/v3/graphs/g1/subgraph')
    expect(calls[0]?.init.method).toBe('POST')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      start_ids: ['ent1', 'ent2'],
      depth: 2,
      direction: 'both',
      tag_ids: [10],
      limit: 300,
    })
  })

  it('previewBulk and runBulk post to the bulk endpoints', async () => {
    stubFetch({ op: 'deprecate', target_type: 'entity', items: [] })
    await previewBulk('g1', { op: 'deprecate', target_type: 'entity', ids: ['ent1'] })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/bulk/preview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      op: 'deprecate',
      target_type: 'entity',
      ids: ['ent1'],
    })

    stubFetch({ succeeded: ['ent1'], failed: [] })
    const result = await runBulk('g1', {
      op: 'delete',
      target_type: 'relation',
      ids: ['rel1'],
      mode: 'partial',
    })
    expect(result).toEqual({ succeeded: ['ent1'], failed: [] })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/bulk')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      op: 'delete',
      target_type: 'relation',
      ids: ['rel1'],
      mode: 'partial',
    })
  })

  it('exportGraph downloads a blob with the format query', async () => {
    stubFetch({}, { blob: true })
    const blob = await exportGraph('g1', 'csv')
    expect(calls[0]?.url).toBe('/v3/graphs/g1/export?format=csv')
    expect(calls[0]?.init.method ?? 'GET').toBe('GET')
    expect(await blob.text()).toBe('a,b\n1,2')
  })

  it('updateNode carries class and visibility patches', async () => {
    stubFetch({ public_id: 'ent1' })
    await updateNode('g1', 'ent1', { class: 'Organization', visibility: 'restricted' })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/nodes/ent1')
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      class: 'Organization',
      visibility: 'restricted',
    })
  })

  it('updateRelation carries visibility alongside existing fields', async () => {
    stubFetch({ public_id: 'rel1' })
    await updateRelation('g1', 'rel1', { type_id: 7, visibility: 'restricted' })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/relations/rel1')
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ type_id: 7, visibility: 'restricted' })
  })
})
