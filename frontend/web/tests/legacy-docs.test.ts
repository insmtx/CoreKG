import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { UnsupportedCommandError } from '../src/api/v3/legacy'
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

const space = {
  id: 'spc_a',
  name: 'Product',
  description: '手册',
  type: 'team',
  status: 'active',
  data_source_type: 'standard',
  data_source_subtype: 'standard',
  created_at: '2026-12-04T00:00:00.000Z',
}

function node(overrides: Record<string, unknown> = {}) {
  return {
    id: 'nod_a',
    parent_id: null,
    document_id: null,
    name: 'report.pdf',
    is_dir: false,
    sort: 0,
    created_at: '2026-12-04T00:00:00.000Z',
    ...overrides,
  }
}

describe('knowledge base commands', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists knowledge bases with numeric ids that map back', async () => {
    stubFetch([{ method: 'GET', match: (url) => url === '/v3/spaces', body: { items: [space] } }])

    const result = (await send('forest.ListForest', { limit: 20, offset: 0 })) as any

    expect(result.total).toBe(1)
    expect(typeof result.Data[0].ID).toBe('number')
    expect(result.Data[0].name).toBe('Product')
    expect(result.Data[0].forest_type).toBe('file')
    expect(publicIdOf(result.Data[0].ID)).toBe('spc_a')
  })

  it('filters by forest_type and name', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/spaces',
        body: { items: [space, { ...space, id: 'spc_b', name: 'Sheets', data_source_type: 'excel' }] },
      },
    ])

    const result = (await send('forest.ListForest', {
      filters: [{ field: 'forest_type', value: ['data'] }],
    })) as any

    expect(result.Data.map((item: any) => item.name)).toEqual(['Sheets'])
  })

  it('builds the knowledge tree from spaces and their documents', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/spaces',
        body: {
          items: [
            space,
            { ...space, id: 'spc_qa', name: 'FAQ', data_source_type: 'qa' },
          ],
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/tree?space_id=spc_a'),
        body: {
          items: [node(), node({ id: 'nod_dir', name: 'folder', is_dir: true })],
        },
      },
    ])

    const result = (await send('forest.GetResourceBaseInfo', {})) as any

    expect(result.tree).toHaveLength(2)
    expect(result.tree[0]).toMatchObject({
      node_type: 'forest',
      forest_type: 'file',
      key: String(result.tree[0].id),
    })
    expect(result.tree[0].children).toHaveLength(1)
    expect(result.tree[0].children[0]).toMatchObject({
      node_type: 'file',
      name: 'report.pdf',
    })
    expect(result.tree[1]).toMatchObject({
      node_type: 'forest',
      forest_type: 'qa',
      children: [],
    })
  })

  it('treats a private knowledge base as the creator-only custom scope', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/workspaces',
        body: { items: [{ id: 'ws_1', name: 'Main', status: 'active' }] },
      },
      { method: 'POST', match: (url) => url === '/v3/spaces', body: { ...space, id: 'spc_new' } },
    ])

    const result = (await send('forest.CreateForest', {
      name: 'Private',
      public_scope: 'private',
    })) as any

    expect(publicIdOf(result.forest_id)).toBe('spc_new')
    expect(calls.some((call) => call.url === '/v3/spaces' && call.init.method === 'POST')).toBe(true)
  })

  it('creates a knowledge base in the default workspace', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/workspaces',
        body: { items: [{ id: 'ws_1', name: 'Main', status: 'active' }] },
      },
      { method: 'POST', match: (url) => url === '/v3/spaces', body: { ...space, id: 'spc_new' } },
    ])

    const result = (await send('forest.CreateForest', {
      name: 'New',
      description: 'desc',
      public_scope: 'company',
      data_source_type: 'db',
      data_source_subtype: 'mysql',
    })) as any

    expect(publicIdOf(result.forest_id)).toBe('spc_new')
    const post = calls.find((call) => call.init.method === 'POST')!
    expect(JSON.parse(String(post.init.body))).toMatchObject({
      workspace: 'ws_1',
      name: 'New',
      description: 'desc',
      data_source_type: 'db',
      data_source_subtype: 'mysql',
    })
  })

  it('pages the tree and passes the parent folder through', async () => {
    const spaceId = numericId('spc_lf')
    const folderId = numericId('fld_1')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/tree'),
        body: {
          items: [
            node({ id: 'n1', parent_id: 'fld_1' }),
            node({ id: 'n2', parent_id: 'fld_1' }),
            node({ id: 'n3', parent_id: 'fld_1' }),
          ],
        },
      },
    ])

    const result = (await send('forest.ListFile', {
      forest_id: spaceId,
      limit: 2,
      offset: 1,
      filters: [{ field: 'parent_id', value: [String(folderId)] }],
    })) as any

    const url = new URL(calls[0]!.url, 'http://localhost')
    expect(url.searchParams.get('space_id')).toBe('spc_lf')
    expect(url.searchParams.get('parent_id')).toBe('fld_1')
    expect(result.total).toBe(3)
    expect(result.data).toHaveLength(2)
    expect(result.data[0].parent_id).toBe(folderId)
  })

  it('resolves the preview url through the document and its version', async () => {
    const fileId = numericId('nod_p')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/nodes/nod_p',
        body: node({ id: 'nod_p', document_id: 'doc_1' }),
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc_1',
        body: {
          document: {
            id: 'doc_1',
            space_id: 'spc_a',
            title: 'report.pdf',
            mime_type: 'application/pdf',
            current_version_id: 7,
            status: 'active',
            created_at: '2026-12-04T00:00:00.000Z',
          },
          versions: [{ version_no: 2 }],
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/doc_1/versions/2/preview-url'),
        body: { url: 'https://files/report.pdf' },
      },
    ])

    const result = (await send('forest.PreviewFileByURL', { file_id: fileId })) as any

    expect(result.url).toBe('https://files/report.pdf')
    expect(calls.map((call) => call.url)).toContain(
      '/v3/documents/doc_1/versions/2/preview-url',
    )
  })

  it('rejects commands that have no backend yet', async () => {
    await expect(send('forest.RetryParse', { id: 1 })).rejects.toBeInstanceOf(
      UnsupportedCommandError,
    )
  })

  it('answers the sidebar default-project lookup without a backend call', async () => {
    const calls = stubFetch([])
    await expect(send('forest.GetDefaultProject', {})).resolves.toEqual({
      file: { project_id: 0 },
      agent: { project_id: 0 },
    })
    expect(calls).toHaveLength(0)
  })
})

describe('knowledge tag commands', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps tag groups, tags and the tag tree to V2 shapes', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups'),
        body: {
          items: [{ id: 'tgr_a', name: '部门', created_at: '2026-12-04T00:00:00.000Z' }],
          total: 1,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tags/tree'),
        body: {
          groups: [
            { id: 'tgr_a', name: '部门', tags: [{ id: 'tag_a', name: '研发' }] },
          ],
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tags?'),
        body: {
          items: [
            {
              id: 'tag_a',
              name: '研发',
              group_id: 'tgr_a',
              group_name: '部门',
              created_at: '2026-12-04T00:00:00.000Z',
            },
          ],
          total: 1,
        },
      },
    ])

    const groups = (await send('forest.ListTagGroup', { limit: 10, offset: 0 })) as any
    expect(groups.total).toBe(1)
    expect(groups.list[0]).toMatchObject({ name: '部门', create_at: 1796342400 })

    const tags = (await send('forest.ListResourceTag', { limit: 10, offset: 0 })) as any
    expect(tags.list[0]).toMatchObject({ name: '研发', tag_group_name: '部门' })

    const tree = (await send('forest.GetTagTree', {})) as any
    expect(tree.group_list[0].tag_group_name).toBe('部门')
    expect(tree.group_list[0].tag_list[0].tag_name).toBe('研发')
  })

  it('attaches tags to the node document using public tag ids', async () => {
    const tagKey = numericId('tag_a')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/nodes/nod_f',
        body: node({ id: 'nod_f', document_id: 'doc_1' }),
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/documents/doc_1/tags',
        body: { tag_ids: ['tag_a'] },
      },
    ])

    const result = await send('forest.SetResourceTag', {
      resource_id: numericId('nod_f'),
      resource_type: 'file',
      tag_ids: [tagKey],
    })

    expect(result).toEqual({})
    const call = calls.find((item) => item.url === '/v3/documents/doc_1/tags')
    expect(JSON.parse(String(call?.init.body))).toEqual({ tag_ids: ['tag_a'] })
  })

  it('finds tagged files across every space when forest_id is zero', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/spaces',
        body: {
          items: [
            space,
            { ...space, id: 'spc_b', name: 'Other', data_source_type: 'qa' },
          ],
        },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/tree?space_id=spc_a',
        body: {
          items: [
            node({ id: 'nod_tagged', document_id: 'doc_1', tags: [{ id: 'tag_a', name: '研发' }] }),
            node({ id: 'nod_plain' }),
          ],
        },
      },
    ])

    const result = (await send('forest.ListFile', {
      forest_id: 0,
      limit: 10,
      offset: 0,
      filters: [{ field: 'tag_ids', value: [String(numericId('tag_a'))] }],
    })) as any

    expect(result.total).toBe(1)
    expect(result.data[0].file_id).toBe(numericId('nod_tagged'))
  })

  it('surfaces tags on file rows from the document tree', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/spaces',
        body: { items: [space] },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/tree'),
        body: {
          items: [
            node({
              id: 'nod_f',
              document_id: 'doc_1',
              tags: [{ id: 'tag_a', name: '研发' }],
            }),
          ],
        },
      },
    ])

    const result = (await send('forest.ListFile', {
      forest_id: numericId('spc_a'),
      limit: 10,
      offset: 0,
    })) as any

    expect(result.data[0].tag_list).toEqual([
      { tag_id: numericId('tag_a'), tag_name: '研发' },
    ])
  })
})
