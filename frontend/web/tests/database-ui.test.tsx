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
} from '../src/api/v3/domains/database'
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
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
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
    config_schema: { type: "object", properties: {}, additionalProperties: false },
    resource_types: [],
    ui: { entry: 'database' },
  }
}

function connectionRoutes(overrides: RouteStub[] = []): RouteStub[] {
  return [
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
      body: {
        items: [{ name: 'orders', primary_key: 'id', columns: ['id', 'name'] }],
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
    ...overrides,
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
  return Array.from(container.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(text),
  )
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

function setNativeValue(element: HTMLTextAreaElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value',
  )?.set
  setValue?.call(element, value)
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
    expect(await deleteDatabaseConnection('ns1', 'c 1')).toBeUndefined()

    const create = calls.find((call) => call.init.method === 'POST' && call.url.endsWith('/connections'))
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
    const del = calls.find((call) => call.init.method === 'DELETE')
    expect(del?.url).toBe('/v3/namespaces/ns1/database/connections/c%201')
  })
})

describe('namespace database page UI', () => {
  it('admin with enabled plugin lists connections and runs a readonly query', async () => {
    setupNamespace(true)
    const calls = stubFetch(connectionRoutes())

    const container = await renderPage()
    expect(container.textContent).toContain('erp')
    expect(container.textContent).toContain('SOURCE_ERP')
    expect(container.textContent).toContain(
      '只读 SQL 不是数据库权限边界，生产连接必须使用只读数据库账号。',
    )
    expect(findButton(container, '新建连接')).toBeDefined()

    const browse = findButton(container, '浏览')
    expect(browse).toBeDefined()
    await click(browse!)
    expect(container.textContent).toContain('orders')

    const viewRows = findButton(container, '查看')
    expect(viewRows).toBeDefined()
    await click(viewRows!)
    expect(container.textContent).toContain('订单甲')

    const sqlInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="只读 SQL 查询"]',
    )
    expect(sqlInput).not.toBeNull()
    await act(() => {
      setNativeValue(sqlInput!, 'select id from orders')
      sqlInput!.dispatchEvent(new Event('input', { bubbles: true }))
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
    expect(
      Array.from(container.querySelectorAll('button')).some((button) =>
        button.textContent?.includes('新建连接'),
      ),
    ).toBe(false)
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
      setNativeValue(sqlInput, 'select 1')
      sqlInput.dispatchEvent(new Event('input', { bubbles: true }))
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
      setNativeValue(sqlAgain, 'select 2')
      sqlAgain.dispatchEvent(new Event('input', { bubbles: true }))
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
          (route.match(tablesUrl) || route.match(ordersRowsUrl))
        ),
    )
    routes.push(
      {
        method: 'GET',
        match: (url) => url === tablesUrl,
        body: {
          items: [
            { name: 'orders', primary_key: 'id', columns: ['id', 'name'] },
            { name: 'items', primary_key: 'id', columns: ['id', 'title'] },
          ],
        },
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
        button.textContent?.includes('查看'),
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
