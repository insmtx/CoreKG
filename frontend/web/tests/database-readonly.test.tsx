import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseConnectionsPage } from '../src/v3/pages/namespace/DatabaseConnectionsPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { initTestI18n } from './i18n'

type RouteStub = {
  method: string
  match: (url: string) => boolean
  body?: unknown
  status?: number
}

function stubFetch(routes: RouteStub[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const route = routes.find(
        (item) => item.method === (init.method ?? 'GET') && item.match(String(url)),
      )
      if (route === undefined) throw new Error(`unexpected request: ${init.method} ${url}`)
      return new Response(route.status === 204 ? null : JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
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

function plugin(enabled: boolean): NamespacePluginResponse {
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

function routes(pluginRoute?: RouteStub): RouteStub[] {
  return [
    pluginRoute ?? {
      method: 'GET',
      match: (url) => url === '/v3/namespaces/ns1/plugins',
      body: { items: [plugin(true)] },
    },
    {
      method: 'GET',
      match: (url) => url === '/v3/namespaces/ns1/database/connections',
      body: { items: [CONNECTION] },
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

const roots: Array<ReturnType<typeof createRoot>> = []

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function renderPage() {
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
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/namespaces/ns1/database'] },
        createElement(
          App,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/namespaces/:id/database',
              element: createElement(DatabaseConnectionsPage),
            }),
          ),
        ),
      ),
    )
  })
  await flush()
  return container
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(text),
  )
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  useNamespacePluginsStore.setState({ entries: {} })
  useNamespaceStore.setState({ namespaces: [], currentId: null, loaded: false, loading: false })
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

describe('database page disabled-plugin state', () => {
  it('shows a persistent warning and read-only view when source.database is disabled', async () => {
    setupNamespace(true)
    stubFetch(routes({
      method: 'GET',
      match: (url) => url === '/v3/namespaces/ns1/plugins',
      body: { items: [plugin(false)] },
    }))

    const container = await renderPage()
    expect(container.textContent).toContain(
      '「数据库连接」已停用，当前为只读视图；启用后可继续编辑。',
    )
    expect(container.textContent).toContain('erp')
    expect(findButton(container, '新建连接')).toBeUndefined()
    expect(findButton(container, '编辑')).toBeUndefined()
    expect(findButton(container, '测试')).toBeUndefined()
    expect(findButton(container, '删除')).toBeUndefined()
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href="/namespaces/ns1/capabilities"]',
    )
    expect(link?.textContent).toContain('前往能力与插件')
  })

  it('keeps management actions for admins when enabled and hides them for members', async () => {
    setupNamespace(true)
    stubFetch(routes())
    const admin = await renderPage()
    await flush()
    expect(admin.textContent).not.toContain('当前为只读视图')
    expect(findButton(admin, '新建连接')).toBeDefined()
    expect(findButton(admin, '编辑')).toBeDefined()
    expect(findButton(admin, '测试')).toBeDefined()
    expect(findButton(admin, '删除')).toBeDefined()

    useNamespacePluginsStore.setState({ entries: {} })
    setupNamespace(false)
    stubFetch(routes())
    const member = await renderPage()
    await flush()
    expect(member.textContent).toContain('erp')
    expect(findButton(member, '新建连接')).toBeUndefined()
    expect(findButton(member, '编辑')).toBeUndefined()
    expect(findButton(member, '测试')).toBeUndefined()
    expect(findButton(member, '删除')).toBeUndefined()
  })

  it('treats a failed plugin load as disabled without crashing', async () => {
    setupNamespace(true)
    stubFetch(routes({
      method: 'GET',
      match: (url) => url === '/v3/namespaces/ns1/plugins',
      status: 500,
      body: { error: 'boom' },
    }))

    const container = await renderPage()
    expect(container.textContent).toContain('erp')
    expect(findButton(container, '新建连接')).toBeUndefined()
    expect(findButton(container, '编辑')).toBeUndefined()
    expect(findButton(container, '删除')).toBeUndefined()
  })
})
