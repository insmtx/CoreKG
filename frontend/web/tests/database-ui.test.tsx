import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDatabaseConnection,
  deleteDatabaseConnection,
  listDatabaseConnections,
  listDatabaseRows,
  queryDatabase,
  testDatabaseDraft,
} from '../src/api/v3/domains/database'
import { resultCsv } from '../src/v3/pages/namespace/database/SqlWorkspace'
import { DatabaseConnectionsPage } from '../src/v3/pages/namespace/DatabaseConnectionsPage'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'

type RouteStub = {
  method: string
  match: (url: string) => boolean
  body?: unknown
  status?: number
  /** 自定义响应（如延迟 resolve 的 Promise），优先于 body/status。 */
  respond?: () => Response | Promise<Response>
}

function jsonRoute(status: number, body: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function stubFetch(routes: RouteStub[]) {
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
      if (route.respond !== undefined) {
        return await route.respond()
      }
      return jsonRoute(route.status ?? 200, route.body)
    }),
  )
  return calls
}

const CONNECTION = {
  id: 'conn1',
  namespace_id: 'ns1',
  name: 'erp',
  driver: 'postgres' as const,
  dsn_ref: 'SOURCE_ERP',
  schema_name: 'public',
  allowed_tables: [{ name: 'orders', primary_key: 'id', columns: ['id', 'name'] }],
  status: 'active' as const,
  last_test_ok: true,
  last_tested_at: '2026-12-15T00:00:00.000Z',
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
}

const HISTORY_RECORD = {
  id: 'rec1',
  connection_id: 'conn1',
  principal_kind: 'user' as const,
  principal_id: '42',
  action: 'query' as const,
  sql: 'select id from orders where id = $1',
  sql_complete: false,
  parameterized: true,
  sql_sha256: 'a'.repeat(64),
  success: false,
  error_code: 'permission_denied',
  row_count: 1,
  affected_rows: null,
  elapsed_ms: 5,
  truncated: false,
  has_result: true,
  created_at: '2026-12-15T00:00:00.000Z',
}

function databasePlugin(enabled: boolean): NamespacePluginResponse {
  return {
    key: 'source.database',
    name: 'source.database',
    version: '1.0.0',
    kinds: ['capability'],
    enabled,
    default_enabled: true,
    config: {},
    config_schema: { type: 'object', properties: {}, additionalProperties: false },
    resource_types: [],
    ui: { entry: 'database' },
  }
}

function connectionRoutes(overrides: RouteStub[] = []): RouteStub[] {
  return [
    ...overrides,
    {
      method: 'GET',
      match: (url) => url === '/v3/namespaces/ns1/plugins',
      body: { items: [databasePlugin(true)] },
    },
    {
      method: 'GET',
      match: (url) => url === '/v3/namespaces/ns1/database/connections',
      body: { items: [CONNECTION] },
    },
    {
      method: 'GET',
      match: (url) => url === '/v3/namespaces/ns1/database/connections/conn1/tables',
      body: { items: [{ name: 'orders' }], truncated: true, offset: 0 },
    },
    {
      method: 'GET',
      match: (url) =>
        url === '/v3/namespaces/ns1/database/connections/conn1/tables/orders/columns',
      body: {
        items: [{ name: 'id', data_type: 'integer', nullable: false, primary_key: true }],
      },
    },
    {
      method: 'GET',
      match: (url) =>
        url ===
        '/v3/namespaces/ns1/database/connections/conn1/tables/orders/rows?offset=0&limit=50',
      body: { columns: ['id', 'name'], rows: [['1', '订单甲']], offset: 0, limit: 50 },
    },
    {
      method: 'GET',
      match: (url) =>
        url === '/v3/namespaces/ns1/database/connections/conn1/history?limit=100',
      body: { items: [HISTORY_RECORD] },
    },
    {
      method: 'GET',
      match: (url) =>
        url === '/v3/namespaces/ns1/database/connections/conn1/saved-queries',
      body: { items: [] },
    },
    {
      method: 'POST',
      match: (url) => url === '/v3/namespaces/ns1/database/connections/conn1/query',
      body: {
        columns: ['id'],
        rows: [['1']],
        truncated: true,
        row_count: 1,
        elapsed_ms: 2,
      },
    },
  ]
}

function setupNamespace(isAdmin: boolean) {
  useNamespaceStore.setState({
    namespaces: [
      {
        id: 'ns1',
        name: '测试',
        description: '',
        status: 'active',
        created_at: '2026-12-15T00:00:00.000Z',
        is_admin: isAdmin,
      },
    ],
    currentId: 'ns1',
    loaded: true,
  })
}

function stubMatchMedia() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

const roots: Array<ReturnType<typeof createRoot>> = []

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function render(node: ReactNode, path = '/') {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          LoginGlobalContext.Provider,
          {
            value: {
              version: { refresh: () => {} },
              admin: { admin: [], adminIds: [] },
              commonInfo: { refresh: () => {} },
              messageNotificationCount: { count: 0, refresh: () => {} },
            } as never,
          },
          createElement(App, null, node),
        ),
      ),
    )
  })
  await flush()
  return container
}

/** 反复冲刷微任务与定时器，直到 fetch 链完成渲染。 */
async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function renderPage() {
  return render(
    createElement(
      Routes,
      null,
      createElement(Route, {
        path: '/namespaces/:id/database',
        element: createElement(DatabaseConnectionsPage),
      }),
    ),
    '/namespaces/ns1/database',
  )
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  const normalized = text.replace(/\s+/g, '')
  return Array.from(container.querySelectorAll('button')).find((button) =>
    button.textContent?.replace(/\s+/g, '').includes(normalized),
  )
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

function setNativeTextValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  setValue?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  localStorage.clear()
  useNamespacePluginsStore.setState({ entries: {} })
  useNamespaceStore.setState({ namespaces: [], currentId: null, loaded: false, loading: false })
  useLocalStore.setState({
    token: 'token',
    userInfo: { id: '', name: '', avatar: '', uinId: '' },
    uinList: [],
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('database connections API', () => {
  it('encodes ids and sends snake_case payloads', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns%2F1/database/connections',
        body: { items: [] },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/namespaces/ns%2F1/database/connections',
        body: CONNECTION,
      },
      {
        method: 'GET',
        match: (url) =>
          url ===
          '/v3/namespaces/ns1/database/connections/c%201/tables/orders%201/rows?offset=0&limit=50',
        body: { columns: [], rows: [], offset: 0, limit: 50 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/namespaces/ns1/database/connections/conn1/query',
        body: { columns: [], rows: [], truncated: false, row_count: 0, elapsed_ms: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/namespaces/ns1/database/connections/test',
        body: {
          connection_status: 'valid',
          failure_reason: '',
          version: '16',
          table_count: 1,
          tables_truncated: false,
          elapsed_ms: 3,
        },
      },
      {
        method: 'DELETE',
        match: (url) => url === '/v3/namespaces/ns1/database/connections/c%201',
        status: 204,
      },
    ])

    await listDatabaseConnections('ns/1')
    await createDatabaseConnection('ns/1', {
      name: 'erp',
      driver: 'postgres',
      dsn_ref: 'SOURCE_ERP',
      schema_name: 'public',
      allowed_tables: [{ name: 'orders', primary_key: 'id', columns: ['id'] }],
    })
    await listDatabaseRows('ns1', 'c 1', 'orders 1', 0, 50)
    await queryDatabase('ns1', 'conn1', { sql: 'select 1' })
    await testDatabaseDraft('ns1', {
      driver: 'sqlite',
      dsn_ref: 'SOURCE_SQLITE',
      allowed_tables: [],
    })
    expect(await deleteDatabaseConnection('ns1', 'c 1')).toBeUndefined()

    const create = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/connections'),
    )
    expect(JSON.parse(String(create?.init.body))).toEqual({
      name: 'erp',
      driver: 'postgres',
      dsn_ref: 'SOURCE_ERP',
      schema_name: 'public',
      allowed_tables: [{ name: 'orders', primary_key: 'id', columns: ['id'] }],
    })
    const query = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/query'),
    )
    expect(JSON.parse(String(query?.init.body))).toEqual({ sql: 'select 1' })
    const draft = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/connections/test'),
    )
    expect(JSON.parse(String(draft?.init.body))).toEqual({
      driver: 'sqlite',
      dsn_ref: 'SOURCE_SQLITE',
      allowed_tables: [],
    })
    const del = calls.find((call) => call.init.method === 'DELETE')
    expect(del?.url).toBe('/v3/namespaces/ns1/database/connections/c%201')
  })
})


function findRow(container: HTMLElement, text: string): HTMLTableRowElement | undefined {
  return Array.from(container.querySelectorAll('tr')).find((row) =>
    row.textContent?.includes(text),
  )
}

async function clickTab(container: HTMLElement, label: string) {
  const tab = Array.from(container.querySelectorAll('[role="tab"]')).find((node) =>
    node.textContent?.includes(label),
  )
  expect(tab).toBeDefined()
  await click(tab!)
}

function openAntdSelect(container: HTMLElement, ariaLabel: string): Element {
  const input = container.querySelector(`[aria-label="${ariaLabel}"]`)
  expect(input).not.toBeNull()
  const root = input!.closest('.ant-select') ?? input!
  const selector = root.querySelector('.ant-select-selector') ?? root
  void act(() => {
    selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  return selector
}

async function chooseAntdOptionIn(selectRoot: ParentNode, label: string) {
  const input = selectRoot.querySelector('[role="combobox"]')
  const root = input?.closest('.ant-select') ?? selectRoot
  const selector = root.querySelector('.ant-select-selector') ?? root
  await act(() => {
    selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  await flush()
  const options = Array.from(document.querySelectorAll('.ant-select-item-option')).filter(
    (node) => node.textContent?.trim() === label,
  )
  expect(options.length).toBeGreaterThan(0)
  const option = options[options.length - 1]!
  await act(() => {
    option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    option.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    option.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

async function chooseAntdOption(container: HTMLElement, ariaLabel: string, label: string) {
  const input = container.querySelector(`[aria-label="${ariaLabel}"]`)
  expect(input).not.toBeNull()
  await chooseAntdOptionIn(input!.closest('.ant-select') ?? input!, label)
}

const REQUEST_EXECUTE = {
  id: 'req-exec',
  request_kind: 'execute' as const,
  action: 'execute' as const,
  api_key: { id: 'key1', name: 'erp-agent' },
  connection: { id: 'conn1', name: 'erp' },
  reason: '同步订单状态',
  sql: 'update orders set status = $1 where id = $2',
  params_text: '["done", 1]',
  params: [999],
  status: 'pending' as const,
  expires_at: '2026-12-17T00:10:00.000Z',
  created_at: '2026-12-17T00:00:00.000Z',
}

const REQUEST_ACCESS = {
  id: 'req-access',
  request_kind: 'access' as const,
  action: 'query' as const,
  api_key: { id: 'key2', name: 'report-agent' },
  connection: null,
  reason: '对账查询',
  sql: 'select id from orders where id = ?',
  params_text: '[7]',
  status: 'pending' as const,
  expires_at: '2026-12-17T00:10:00.000Z',
  created_at: '2026-12-17T00:00:00.000Z',
}

const REQUEST_LIST_ROUTES: RouteStub[] = [
  {
    method: 'GET',
    match: (url) => url === '/v3/namespaces/ns1/database/requests',
    body: { items: [REQUEST_EXECUTE, REQUEST_ACCESS] },
  },
]

describe('namespace database page UI', () => {
  it('admin with enabled plugin lists connections and runs a readonly query', async () => {
    setupNamespace(true)
    const calls = stubFetch(connectionRoutes())

    const container = await renderPage()
    expect(container.textContent).toContain('erp')
    expect(container.textContent).toContain('SOURCE_ERP')
    expect(container.textContent).toContain('成功')
    expect(container.textContent).toContain(
      '只读 SQL 不是数据库权限边界，生产连接必须使用只读数据库账号。',
    )
    expect(findButton(container, '新建连接')).toBeDefined()

    const browse = findButton(container, '浏览')
    expect(browse).toBeDefined()
    await click(browse!)
    expect(container.textContent).toContain('orders')

    const viewRows = findButton(container, '查看列与数据')
    expect(viewRows).toBeDefined()
    await click(viewRows!)
    expect(container.textContent).toContain('订单甲')

    const sqlInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="只读 SQL 查询"]',
    )
    expect(sqlInput).not.toBeNull()
    await act(() => {
      setNativeTextValue(sqlInput!, 'select id from orders')
    })
    await flush()
    await click(findButton(container, '执行查询')!)

    expect(container.textContent).toContain('结果已截断')
    const query = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/query'),
    )
    expect(query?.url).toBe('/v3/namespaces/ns1/database/connections/conn1/query')
    expect(JSON.parse(String(query?.init.body))).toEqual({ sql: 'select id from orders' })
  })

  it('hides management buttons when source.database is disabled but keeps the list', async () => {
    setupNamespace(true)
    stubFetch(
      connectionRoutes().map((route) =>
        route.match('/v3/namespaces/ns1/plugins')
          ? { ...route, body: { items: [databasePlugin(false)] } }
          : route,
      ),
    )

    const container = await renderPage()
    expect(container.textContent).toContain('erp')
    expect(container.textContent).toContain('SOURCE_ERP')
    expect(findButton(container, '新建连接')).toBeUndefined()
    expect(findButton(container, '测试')).toBeUndefined()
    expect(findButton(container, '删除')).toBeUndefined()
  })

  it('hides management buttons for non-admin members', async () => {
    setupNamespace(false)
    stubFetch(connectionRoutes())

    const container = await renderPage()
    expect(container.textContent).toContain('erp')
    expect(findButton(container, '新建连接')).toBeUndefined()
    expect(findButton(container, '编辑')).toBeUndefined()
  })

  it('shows all four drivers and tests unsaved drafts through the draft API', async () => {
    setupNamespace(true)
    const calls = stubFetch(
      connectionRoutes([
        {
          method: 'POST',
          match: (url) => url === '/v3/namespaces/ns1/database/connections/test',
          body: {
            connection_status: 'valid',
            failure_reason: '',
            version: '16',
            table_count: 1,
            tables_truncated: false,
            elapsed_ms: 4,
          },
        },
      ]),
    )

    const container = await renderPage()
    await click(findButton(container, '新建连接')!)

    const modal = document.querySelector('.ant-modal') as HTMLElement | null
    expect(modal).not.toBeNull()
    const select = modal!.querySelector('.ant-select-selector')
    expect(select).not.toBeNull()
    await act(() => {
      select!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    await flush()
    const options = Array.from(
      document.querySelectorAll('.ant-select-item-option-content'),
    ).map((node) => node.textContent)
    expect(options).toEqual(expect.arrayContaining(['PostgreSQL', 'MySQL', 'MariaDB', 'SQLite']))

    const dsnInput = modal!.querySelector<HTMLInputElement>('input[aria-label="DSN 引用"]')
    expect(dsnInput).not.toBeNull()
    await act(() => {
      setNativeTextValue(dsnInput!, 'SOURCE_DRAFT')
    })
    await flush()
    const testButton = Array.from(modal!.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('测试连接'),
    )
    expect(testButton).toBeDefined()
    await click(testButton!)
    expect(document.body.textContent).toContain('连接测试通过')
    const draft = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/connections/test'),
    )
    expect(draft).toBeDefined()
    expect(JSON.parse(String(draft?.init.body))).toMatchObject({
      driver: 'postgres',
      dsn_ref: 'SOURCE_DRAFT',
      allowed_tables: [],
    })
  })

  it('shows an empty table whitelist as whole schema', async () => {
    setupNamespace(true)
    const emptyWhitelist = { ...CONNECTION, allowed_tables: [] }
    stubFetch(
      connectionRoutes().map((route) =>
        route.match('/v3/namespaces/ns1/database/connections')
          ? { ...route, body: { items: [emptyWhitelist] } }
          : route,
      ),
    )

    const container = await renderPage()
    expect(container.textContent).toContain('整 Schema（不限制）')
  })

  it('searches and paginates schema tables', async () => {
    setupNamespace(true)
    const calls = stubFetch(
      connectionRoutes([
        {
          method: 'GET',
          match: (url) =>
            url ===
            '/v3/namespaces/ns1/database/connections/conn1/tables?search=ord',
          body: { items: [{ name: 'orders' }], truncated: true, offset: 0 },
        },
        {
          method: 'GET',
          match: (url) =>
            url === '/v3/namespaces/ns1/database/connections/conn1/tables?offset=200',
          body: { items: [{ name: 'items' }], truncated: false, offset: 200 },
        },
      ]),
    )

    const container = await renderPage()
    await click(findButton(container, '浏览')!)
    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索表"]')
    expect(searchInput).not.toBeNull()
    await act(() => {
      setNativeTextValue(searchInput!, 'ord')
    })
    await flush()
    await click(container.querySelector('button.ant-input-search-button')!)
    expect(
      calls.some((call) =>
        call.url.endsWith('/connections/conn1/tables?search=ord'),
      ),
    ).toBe(true)

    // 清除搜索后翻页（默认第一页无搜索）
    await act(() => {
      setNativeTextValue(searchInput!, '')
    })
    await flush()
    await click(container.querySelector('button.ant-input-search-button')!)
    await click(findButton(container, '下一页')!)
    expect(
      calls.some((call) => call.url.endsWith('/connections/conn1/tables?offset=200')),
    ).toBe(true)
    expect(container.textContent).toContain('items')
  })

  it('submits parameters, gates write execution, distinguishes null from empty and exports CSV', async () => {
    setupNamespace(true)
    const calls = stubFetch(
      connectionRoutes([
        {
          method: 'POST',
          match: (url) => url === '/v3/namespaces/ns1/database/connections/conn1/query',
          body: {
            columns: ['id', 'missing', 'blank'],
            rows: [['1', null, '']],
            truncated: false,
            row_count: 1,
            elapsed_ms: 2,
          },
        },
      ]),
    )

    const container = await renderPage()
    await click(findButton(container, '浏览')!)
    const sqlInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="只读 SQL 查询"]',
    )!
    await act(() => {
      setNativeTextValue(sqlInput, 'select id, missing, blank from orders where id = $1')
    })
    const paramsInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="SQL 参数（JSON 数组）"]',
    )!
    await act(() => {
      setNativeTextValue(paramsInput, '[1, "abc"]')
    })
    await flush()
    await click(findButton(container, '执行查询')!)

    const query = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/query'),
    )
    expect(JSON.parse(String(query?.init.body))).toEqual({
      sql: 'select id, missing, blank from orders where id = $1',
      params: [1, 'abc'],
    })
    expect(container.textContent).toContain('NULL')
    expect(container.textContent).toContain('""')
    expect(findButton(container, '导出 CSV')).toBeDefined()
    expect(findButton(container, '执行写入')).toBeDefined()

    const csv = resultCsv(['id', 'name'], [['1', null], ['2', 'a,"b"']])
    expect(csv).toBe('id,name\n1,\n2,"a,""b"""')
  })

  it('hides write execution for non-admin members', async () => {
    setupNamespace(false)
    stubFetch(connectionRoutes())

    const container = await renderPage()
    await click(findButton(container, '浏览')!)
    expect(findButton(container, '执行查询')).toBeDefined()
    expect(findButton(container, '执行写入')).toBeUndefined()
  })

  it('shows history tags, opens result snapshots and manages saved queries', async () => {
    setupNamespace(true)
    const calls = stubFetch(
      connectionRoutes([
        {
          method: 'GET',
          match: (url) => url === '/v3/namespaces/ns1/database/records/rec1/result',
          body: {
            record_id: 'rec1',
            columns: ['id'],
            rows: [['7']],
            truncated: false,
            row_count: 1,
            elapsed_ms: 5,
          },
        },
        {
          method: 'POST',
          match: (url) =>
            url === '/v3/namespaces/ns1/database/connections/conn1/saved-queries',
          status: 201,
          body: {
            id: 'saved1',
            connection_id: 'conn1',
            sql: 'select 1',
            sql_sha256: 'b'.repeat(64),
            created_at: '2026-12-15T00:00:00.000Z',
            updated_at: '2026-12-15T00:00:00.000Z',
          },
        },
        {
          method: 'DELETE',
          match: (url) =>
            url ===
            '/v3/namespaces/ns1/database/connections/conn1/saved-queries/saved1',
          status: 204,
        },
      ]),
    )

    const container = await renderPage()
    await click(findButton(container, '浏览')!)
    expect(container.textContent).toContain('SQL 已截断')
    expect(container.textContent).toContain('参数化')
    expect(container.textContent).toContain('permission_denied')

    await click(findButton(container, '打开快照')!)
    expect(container.textContent).toContain('历史结果快照（rec1）')
    expect(container.textContent).toContain('7')

    const sqlInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="只读 SQL 查询"]',
    )!
    await act(() => {
      setNativeTextValue(sqlInput, 'select 1')
    })
    await flush()
    await click(findButton(container, '收藏 SQL')!)
    const save = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/saved-queries'),
    )
    expect(JSON.parse(String(save?.init.body))).toEqual({ sql: 'select 1' })
    expect(container.textContent).toContain('select 1')

    await click(findButton(container, '取消收藏')!)
    const remove = calls.find((call) => call.init.method === 'DELETE')
    expect(remove?.url).toBe(
      '/v3/namespaces/ns1/database/connections/conn1/saved-queries/saved1',
    )
  })

  it('shows a plugin_disabled hint when the plugin is disabled during execution', async () => {
    setupNamespace(true)
    stubFetch(
      connectionRoutes([
        {
          method: 'POST',
          match: (url) => url === '/v3/namespaces/ns1/database/connections/conn1/query',
          status: 409,
          body: { code: 'plugin_disabled', message: 'plugin_disabled' },
        },
      ]),
    )

    const container = await renderPage()
    await click(findButton(container, '浏览')!)
    const sqlInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="只读 SQL 查询"]',
    )!
    await act(() => {
      setNativeTextValue(sqlInput, 'select 1')
    })
    await flush()
    await click(findButton(container, '执行查询')!)
    expect(container.textContent).toContain('plugin_disabled')
  })

  it('a query in flight when the browse panel closes does not wedge the query flow', async () => {
    setupNamespace(true)
    const queryUrl = '/v3/namespaces/ns1/database/connections/conn1/query'
    let releaseQuery: ((response: Response) => void) | undefined
    const routes = connectionRoutes().filter(
      (route) => !(route.method === 'POST' && route.match(queryUrl)),
    )
    routes.push({
      method: 'POST',
      match: (url) => url === queryUrl,
      respond: () =>
        new Promise<Response>((resolve) => {
          releaseQuery = resolve
        }),
    })
    const calls = stubFetch(routes)

    const container = await renderPage()
    await click(findButton(container, '浏览')!)
    const sqlInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="只读 SQL 查询"]',
    )!
    await act(() => {
      setNativeTextValue(sqlInput, 'select 1')
    })
    await flush()
    await click(findButton(container, '执行查询')!)

    // 旧查询仍在途中时关闭浏览面板，随后旧响应才返回
    await click(findButton(container, '关闭浏览')!)
    await act(async () => {
      releaseQuery?.(
        jsonRoute(200, {
          columns: ['id'],
          rows: [['1']],
          truncated: true,
          row_count: 1,
          elapsed_ms: 1,
        }),
      )
    })
    await flush()

    // 重新浏览后可以再次发起查询（querying 未被卡死）
    await click(findButton(container, '浏览')!)
    const sqlAgain = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="只读 SQL 查询"]',
    )!
    await act(() => {
      setNativeTextValue(sqlAgain, 'select 2')
    })
    await flush()
    const runAgain = findButton(container, '执行查询')!
    expect(runAgain.disabled).toBe(false)
    await click(runAgain)
    const queryCalls = calls.filter((call) => call.url === queryUrl)
    expect(queryCalls.length).toBe(2)
    expect(JSON.parse(String(queryCalls[1]?.init.body))).toEqual({ sql: 'select 2' })
  })

  it('discards stale row pages when tables are clicked out of order', async () => {
    setupNamespace(true)
    const tablesUrl = '/v3/namespaces/ns1/database/connections/conn1/tables'
    const ordersRowsUrl = `${tablesUrl}/orders/rows?offset=0&limit=50`
    const itemsRowsUrl = `${tablesUrl}/items/rows?offset=0&limit=50`
    let releaseOrders: ((response: Response) => void) | undefined
    let releaseItems: ((response: Response) => void) | undefined
    const routes = connectionRoutes().filter(
      (route) =>
        !(
          route.method === 'GET' &&
          (route.match(tablesUrl) ||
            route.match(ordersRowsUrl) ||
            route.match(`${tablesUrl}/orders/columns`))
        ),
    )
    routes.push(
      {
        method: 'GET',
        match: (url) => url === tablesUrl,
        body: {
          items: [{ name: 'orders' }, { name: 'items' }],
          truncated: false,
          offset: 0,
        },
      },
      {
        method: 'GET',
        match: (url) => url === `${tablesUrl}/orders/columns`,
        body: { items: [] },
      },
      {
        method: 'GET',
        match: (url) => url === `${tablesUrl}/items/columns`,
        body: { items: [] },
      },
      {
        method: 'GET',
        match: (url) => url === ordersRowsUrl,
        respond: () =>
          new Promise<Response>((resolve) => {
            releaseOrders = resolve
          }),
      },
      {
        method: 'GET',
        match: (url) => url === itemsRowsUrl,
        respond: () =>
          new Promise<Response>((resolve) => {
            releaseItems = resolve
          }),
      },
    )
    stubFetch(routes)

    const container = await renderPage()
    await click(findButton(container, '浏览')!)
    const viewButtons = () =>
      Array.from(container.querySelectorAll('button')).filter((button) =>
        button.textContent?.includes('查看列与数据'),
      )
    // 先点 orders（慢响应），再点 items（快响应）：orders 的过期响应必须被丢弃
    await click(viewButtons()[0]!)
    await click(viewButtons()[1]!)
    await act(async () => {
      releaseItems?.(
        jsonRoute(200, { columns: ['id', 'title'], rows: [['9', '商品乙']], offset: 0, limit: 50 }),
      )
    })
    await flush()
    await act(async () => {
      releaseOrders?.(
        jsonRoute(200, { columns: ['id', 'name'], rows: [['1', '订单甲']], offset: 0, limit: 50 }),
      )
    })
    await flush()

    expect(container.textContent).toContain('商品乙')
    expect(container.textContent).not.toContain('订单甲')
  })
})

describe('namespace database approvals and grants UI', () => {
  it('lists pending requests with params_text and resolves deny/once/read with connection selection and busy lock', async () => {
    setupNamespace(true)
    let releaseExec: ((response: Response) => void) | undefined
    const calls = stubFetch(
      connectionRoutes([
        ...REQUEST_LIST_ROUTES,
        {
          method: 'POST',
          match: (url) => url === '/v3/namespaces/ns1/database/requests/req-exec/resolve',
          respond: () =>
            new Promise<Response>((resolve) => {
              releaseExec = resolve
            }),
        },
        {
          method: 'POST',
          match: (url) => url === '/v3/namespaces/ns1/database/requests/req-access/resolve',
          body: { ...REQUEST_ACCESS, status: 'denied' },
        },
      ]),
    )

    const container = await renderPage()
    await clickTab(container, '审批请求')
    expect(container.textContent).toContain('erp-agent')
    expect(container.textContent).toContain('#key1')
    expect(container.textContent).toContain('同步订单状态')
    expect(container.textContent).toContain('["done", 1]')
    expect(container.textContent).not.toContain('999')
    expect(container.textContent).toContain('report-agent')
    expect(container.textContent).toContain('未指定')
    expect(container.textContent).toContain('对账查询')

    const execRow = findRow(container, 'erp-agent')!
    let accessRow = findRow(container, 'report-agent')!
    expect(findButton(execRow, '仅此次执行')).toBeDefined()
    expect(findButton(execRow, '授予只读')).toBeUndefined()
    expect(findButton(accessRow, '授予只读')?.disabled).toBe(true)

    // 为 access 请求选择连接后，授予只读按钮才可用
    const selectInput = Array.from(accessRow.querySelectorAll('[aria-label]')).find((node) =>
      node.getAttribute('aria-label')?.startsWith('选择连接'),
    )
    expect(selectInput).toBeDefined()
    const selectRoot = selectInput!.closest('.ant-select') ?? selectInput!
    await act(() => {
      (selectRoot.querySelector('.ant-select-selector') ?? selectRoot).dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true }),
      )
    })
    await flush()
    const connectionOption = Array.from(
      document.querySelectorAll('.ant-select-item-option'),
    ).find((node) => node.textContent?.trim() === 'erp')
    expect(connectionOption).toBeDefined()
    await click(connectionOption!)
    expect(findButton(accessRow, '授予只读')?.disabled).toBe(false)

    const execOnce = findButton(execRow, '仅此次执行')!
    await click(execOnce)
    // 处理中禁用所有请求动作，防止重复点击
    expect(findButton(execRow, '拒绝')?.disabled).toBe(true)
    expect(findButton(accessRow, '授予只读')?.disabled).toBe(true)
    await act(async () => {
      releaseExec?.(jsonRoute(200, { ...REQUEST_EXECUTE, status: 'completed' }))
    })
    await flush()
    const onceCall = calls.find(
      (call) =>
        call.init.method === 'POST' &&
        call.url.endsWith('/requests/req-exec/resolve'),
    )
    expect(JSON.parse(String(onceCall?.init.body))).toEqual({ decision: 'once' })
    expect(container.textContent).toContain('请求 req-exec 已处理（once）')

    accessRow = findRow(container, 'report-agent')!
    await click(findButton(accessRow, '授予只读')!)
    const readCall = calls.find(
      (call) =>
        call.init.method === 'POST' &&
        call.url.endsWith('/requests/req-access/resolve') &&
        String(call.init.body).includes('read'),
    )
    expect(JSON.parse(String(readCall?.init.body))).toEqual({
      decision: 'read',
      connection_id: 'conn1',
    })

    accessRow = findRow(container, 'report-agent')!
    await click(findButton(accessRow, '拒绝')!)
    const denyCall = calls.find(
      (call) =>
        call.init.method === 'POST' &&
        call.url.endsWith('/requests/req-access/resolve') &&
        String(call.init.body).includes('deny'),
    )
    expect(JSON.parse(String(denyCall?.init.body))).toEqual({ decision: 'deny' })
  })

  it('shows resolve errors and hides actions for members without write permission', async () => {
    setupNamespace(true)
    stubFetch(
      connectionRoutes([
        ...REQUEST_LIST_ROUTES,
        {
          method: 'POST',
          match: (url) => url === '/v3/namespaces/ns1/database/requests/req-exec/resolve',
          status: 409,
          body: { code: 'database_request_conflict', message: 'database_request_conflict' },
        },
      ]),
    )
    const container = await renderPage()
    await clickTab(container, '审批请求')
    const execRow = findRow(container, 'erp-agent')!
    await click(findButton(execRow, '拒绝')!)
    expect(container.textContent).toContain('database_request_conflict')

    setupNamespace(false)
    useNamespacePluginsStore.setState({ entries: {} })
    stubFetch(connectionRoutes(REQUEST_LIST_ROUTES))
    const member = await renderPage()
    await clickTab(member, '审批请求')
    expect(member.textContent).toContain('erp-agent')
    expect(member.textContent).toContain('无处理权限')
    expect(findButton(member, '拒绝')).toBeUndefined()
  })

  it('sets default and per-API-key grant overrides and clears inheritance', async () => {
    setupNamespace(true)
    const calls = stubFetch(
      connectionRoutes([
        {
          method: 'GET',
          match: (url) =>
            url === '/v3/namespaces/ns1/database/connections/conn1/grants',
          body: {
            default_level: 'read',
            overrides: [{ api_key_id: 'key1', api_key_name: 'erp-agent', level: 'ask' }],
          },
        },
        {
          method: 'GET',
          match: (url) => url === '/v3/api-keys',
          body: {
            items: [
              { id: 'key1', name: 'erp-agent' },
              { id: 'key2', name: 'report-agent' },
            ],
          },
        },
        {
          method: 'PUT',
          match: (url) =>
            url === '/v3/namespaces/ns1/database/connections/conn1/grants/default',
          body: { default_level: 'write' },
        },
        {
          method: 'PUT',
          match: (url) =>
            url ===
            '/v3/namespaces/ns1/database/connections/conn1/grants/api-keys/key1',
          body: { level: null },
        },
        {
          method: 'PUT',
          match: (url) =>
            url ===
            '/v3/namespaces/ns1/database/connections/conn1/grants/api-keys/key2',
          body: { level: 'none' },
        },
      ]),
    )

    const container = await renderPage()
    await clickTab(container, '授权管理')
    expect(container.textContent).toContain('API Key 仍需 Namespace 读权限才生效')
    expect(container.textContent).toContain('erp-agent')
    expect(container.textContent).toContain('report-agent')

    await chooseAntdOption(container, '默认授权级别', 'write')
    const defaultCall = calls.find((call) => call.init.method === 'PUT' && call.url.endsWith('/grants/default'))
    expect(defaultCall?.url).toBe(
      '/v3/namespaces/ns1/database/connections/conn1/grants/default',
    )
    expect(JSON.parse(String(defaultCall?.init.body))).toEqual({ level: 'write' })

    const key1Row = findRow(container, 'erp-agent')!
    await chooseAntdOptionIn(key1Row, '继承默认')
    const clearCall = calls.find(
      (call) =>
        call.init.method === 'PUT' &&
        call.url.endsWith('/grants/api-keys/key1'),
    )
    expect(JSON.parse(String(clearCall?.init.body))).toEqual({ level: null })

    const key2Row = findRow(container, 'report-agent')!
    await chooseAntdOptionIn(key2Row, 'none')

    const overrideCall = calls.find(
      (call) =>
        call.init.method === 'PUT' &&
        call.url.endsWith('/grants/api-keys/key2'),
    )
    expect(JSON.parse(String(overrideCall?.init.body))).toEqual({ level: 'none' })
  })
})
