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
      return new Response(JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

const tables = JSON.stringify([
  { name: 'orders', primary_key: 'id', columns: ['id', 'amount'] },
])

const source = {
  id: 'src_1',
  namespace_id: 'spc_db',
  source_type: 'database',
  name: 'orders',
  config: {
    dsn_ref: 'SOURCE_MYSQL_ORDERS',
    schema: 'public',
    tables: [{ name: 'orders', primary_key: 'id', columns: ['id', 'amount'] }],
    batch_size: 100,
  },
  status: 'active',
}

describe('database source commands', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('creates a database source from the V3 config fields', async () => {
    const forestId = numericId('spc_db')
    const calls = stubFetch([
      { method: 'POST', match: (url) => url === '/v3/sources', body: source },
    ])

    const result = (await send('forest.CreateForestDBInstance', {
      forest_id: forestId,
      name: 'orders',
      dsnRef: 'SOURCE_MYSQL_ORDERS',
      schema: 'public',
      tables,
      batchSize: 100,
    })) as any

    expect(publicIdOf(result.forest_db_instance_id)).toBe('src_1')
    const post = calls.find((call) => call.init.method === 'POST')!
    expect(JSON.parse(String(post.init.body))).toMatchObject({
      namespace_id: 'spc_db',
      source_type: 'database',
      name: 'orders',
      config: {
        dsn_ref: 'SOURCE_MYSQL_ORDERS',
        schema: 'public',
        tables: [{ name: 'orders', primary_key: 'id', columns: ['id', 'amount'] }],
        batch_size: 100,
      },
    })
  })

  it('modifies the existing source of the space', async () => {
    const forestId = numericId('spc_db')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/sources?namespace_id=spc_db',
        body: { items: [source] },
      },
      { method: 'PATCH', match: (url) => url === '/v3/sources/src_1', body: source },
    ])

    await send('forest.ModifyForestDBInstance', {
      forest_id: forestId,
      name: 'orders',
      dsnRef: 'SOURCE_MYSQL_ORDERS',
      schema: 'public',
      tables,
    })

    const patch = calls.find((call) => call.init.method === 'PATCH')!
    expect(JSON.parse(String(patch.init.body))).toMatchObject({
      name: 'orders',
      config: {
        dsn_ref: 'SOURCE_MYSQL_ORDERS',
        schema: 'public',
      },
    })
  })

  it('tests an unsaved config before creating it', async () => {
    const forestId = numericId('spc_db')
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/sources/db/test',
        body: { connection_status: 'valid', failure_reason: '' },
      },
    ])

    const result = (await send('forest.TestForestDBInstanceConnection', {
      forest_id: forestId,
      name: 'orders',
      dsnRef: 'SOURCE_MYSQL_ORDERS',
      schema: 'public',
      tables,
    })) as any

    expect(result.connection_status).toBe('valid')
    const post = calls.find((call) => call.init.method === 'POST')!
    expect(JSON.parse(String(post.init.body))).toMatchObject({
      namespace_id: 'spc_db',
      config: { dsn_ref: 'SOURCE_MYSQL_ORDERS', schema: 'public' },
    })
  })

  it('prefills the form from the stored config', async () => {
    const forestId = numericId('spc_db')
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/sources?namespace_id=spc_db',
        body: { items: [source] },
      },
    ])

    const result = (await send('forest.GetForestDBInstance', {
      forest_id: forestId,
    })) as any

    expect(result).toMatchObject({
      name: 'orders',
      dsnRef: 'SOURCE_MYSQL_ORDERS',
      schema: 'public',
      batchSize: 100,
    })
    expect(JSON.parse(result.tables)).toEqual(source.config.tables)
  })
})
