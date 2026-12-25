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

const source = (id: string, name: string) => ({
  id,
  namespace_id: 'spc_excel',
  source_type: 'database',
  name,
  config: {},
  sync_mode: 'manual',
  schedule_cron: '',
  sync_status: 'idle',
  last_sync_at: null,
  status: 'active',
  created_at: '2026-12-04T00:00:00.000Z',
})

const table = (name: string) => ({
  name,
  primary_key: 'id',
  columns: ['id', 'amount'],
})

describe('excel and database knowledge', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists sheets by document proxy and reverse-resolves their ids', async () => {
    const fileId = numericId('doc_x')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/excel/sheets?document_id=doc_x',
        body: {
          items: [
            {
              id: 'sht_1',
              document_id: 'doc_x',
              sheet_index: 0,
              name: 'Sheet1',
              header_row: 0,
              total_rows: 2,
              total_columns: 2,
              columns: [],
            },
          ],
        },
      },
    ])

    const result = (await send('forest.ListExcelSheet', {
      forest_file_ids: [fileId],
    })) as any

    expect(result.sheet_list).toHaveLength(1)
    expect(publicIdOf(result.sheet_list[0].id)).toBe('sht_1')
    expect(calls[0]!.url).toBe('/v3/excel/sheets?document_id=doc_x')
  })

  it('lists database sources as database rows with paging', async () => {
    const namespaceId = numericId('spc_excel')
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/sources?namespace_id=spc_excel',
        body: { items: [source('src_1', 'crm'), source('src_2', 'erp')] },
      },
    ])

    const result = (await send('forest.ListForestDB', {
      forest_id: namespaceId,
      limit: 1,
      offset: 1,
    })) as any

    expect(result.total).toBe(2)
    expect(result.db_list).toHaveLength(1)
    expect(result.db_list[0].db_name).toBe('erp')
    expect(publicIdOf(result.db_list[0].forest_db_id)).toBe('src_2')
  })

  it('lists a source table and builds the header column list', async () => {
    const namespaceId = numericId('spc_excel')
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/sources?namespace_id=spc_excel',
        body: { items: [source('src_1', 'crm')] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/sources/src_1/db/tables',
        body: { items: [table('orders'), table('users')] },
      },
    ])

    const tablesRes = (await send('forest.ListForestTable', {
      forest_id: namespaceId,
      forest_db_name: 'crm',
    })) as any
    expect(tablesRes.total).toBe(2)
    expect(tablesRes.table_list[0].forest_table_name).toBe('orders')

    const header = (await send('forest.GetForestTableMetadata', {
      forest_id: namespaceId,
      forest_db_name: 'crm',
      forest_table_name: 'orders',
    })) as any
    expect(header.column_list.map((item: any) => item.column_name)).toEqual(['id', 'amount'])
  })

  it('streams an excel file answer through the legacy line protocol', async () => {
    const fileId = numericId('doc_chat')
    const namespaceId = numericId('spc_chat')
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/excel/sheets?document_id=doc_chat',
        body: {
          items: [
            {
              id: 'sht_c',
              document_id: 'doc_chat',
              sheet_index: 0,
              name: 'Sheet1',
              header_row: 0,
              total_rows: 1,
              total_columns: 1,
              columns: [],
            },
          ],
        },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/excel/ask',
        body: { answer: '合计 3 行', sql: 'select 1', columns: [], rows: [], sheets: [] },
      },
    ])

    const result = (await send('chat.FileChat', {
      file_id: fileId,
      forest_id: namespaceId,
      question: '多少行',
    })) as any
    const lines = (await new Response(result.body).text())
      .split('\n')
      .filter(Boolean)
      .map((line: string) => JSON.parse(line))

    expect(lines[0]).toEqual({ flag: 'search', content: '' })
    expect(lines.some((line: any) => line.content === '合计 3 行')).toBe(true)
    expect(lines.at(-1)).toEqual({})
  })

  it('rejects a non-excel file chat', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/excel/sheets?document_id='),
        body: { items: [] },
      },
    ])

    await expect(
      send('chat.FileChat', {
        file_id: numericId('doc_pdf'),
        forest_id: numericId('spc_chat'),
        question: 'x',
      }),
    ).rejects.toBeInstanceOf(UnsupportedCommandError)
  })

  it('keeps CAD-only commands unsupported', async () => {
    await expect(send('forest.GetCADFile', { file_id: 1 })).rejects.toBeInstanceOf(
      UnsupportedCommandError,
    )
  })
})
