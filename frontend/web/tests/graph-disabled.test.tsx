import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../src/locales'
import { GraphListPage } from '../src/v3/pages/graph/GraphListPage'
import { GraphEditPage } from '../src/v3/pages/graph/GraphEditPage'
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
  const calls: Array<{ url: string; init: RequestInit }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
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
  return calls
}

function graph() {
  return {
    public_id: 'g1',
    name: '供应链图谱',
    description: '描述',
    status: 'active',
    namespace_id: 'ns1',
    ontology: { public_id: 'o1', version: 1 },
    created_at: '2026-12-15T00:00:00.000Z',
    updated_at: '2026-12-15T00:00:00.000Z',
  }
}

function setGraphPlugin(enabled: boolean) {
  const item: NamespacePluginResponse = {
    key: 'semantic.graph',
    name: 'semantic.graph',
    version: '1.0.0',
    kinds: ['capability'],
    enabled,
    default_enabled: true,
    config: {},
    config_schema: { type: 'object', properties: {}, additionalProperties: false },
    resource_types: [],
    ui: { entry: 'graph' },
  }
  useNamespacePluginsStore.setState({
    entries: {
      ns1: {
        items: [item],
        loading: false,
        loaded: true,
        error: null,
        saving: {},
        configSaving: {},
        rowErrors: {},
      },
    },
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
  for (let index = 0; index < 10; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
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

async function render(path: string, element: ReturnType<typeof createElement>) {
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
          App,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/namespaces/:id/graph', element }),
            createElement(Route, { path: '/namespaces/:id/graph/edit', element }),
          ),
        ),
      ),
    )
  })
  await flush()
  return container
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(text),
  )
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  useNamespaceStore.setState({
    namespaces: [
      {
        id: 'ns1',
        name: '一',
        description: '',
        status: 'active',
        created_at: '2026-12-15T00:00:00.000Z',
        is_admin: true,
      },
    ],
    currentId: 'ns1',
    loaded: true,
    loading: false,
  })
  setGraphPlugin(true)
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  await i18n.changeLanguage('zh-CN')
})

describe('graph plugin gating and localization', () => {
  it('hides write actions and shows a read-only notice when semantic.graph is disabled', async () => {
    setGraphPlugin(false)
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs?namespace_id=ns1',
        body: { items: [graph()] },
      },
    ])
    const container = await render('/namespaces/ns1/graph', createElement(GraphListPage))

    expect(calls[0]?.url).toBe('/v3/graphs?namespace_id=ns1')
    expect(container.textContent).toContain('当前为只读视图')
    expect(buttonByText('新建知识图谱')).toBeUndefined()
    expect(container.querySelector('a[href^="/namespaces/ns1/graph/edit"]')).toBeNull()
    expect(container.textContent).not.toContain('归档')
    expect(
      container.querySelector('a[href="/namespaces/ns1/graph/search-relationship?id=g1"]'),
    ).not.toBeNull()
  })

  it('shows write actions when semantic.graph is enabled', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs?namespace_id=ns1',
        body: { items: [graph()] },
      },
    ])
    const container = await render('/namespaces/ns1/graph', createElement(GraphListPage))

    expect(container.textContent).not.toContain('当前为只读视图')
    expect(buttonByText('新建知识图谱')).toBeDefined()
    expect(
      container.querySelector('a[href="/namespaces/ns1/graph/edit?id=g1"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain('归档')
  })

  it('switches key graph labels between Chinese and English', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs?namespace_id=ns1',
        body: { items: [graph()] },
      },
    ])
    const container = await render('/namespaces/ns1/graph', createElement(GraphListPage))
    expect(container.textContent).toContain('知识图谱')

    await act(async () => {
      await i18n.changeLanguage('en-US')
    })
    await flush()
    expect(container.textContent).toContain('Knowledge graphs')
    expect(buttonByText('New graph')).toBeDefined()
    expect(container.textContent).toContain('Edit rules')
  })

  it('shows the disabled page instead of the edit form when semantic.graph is disabled', async () => {
    setGraphPlugin(false)
    stubFetch([])
    const container = await render(
      '/namespaces/ns1/graph/edit?id=g1',
      createElement(GraphEditPage),
    )
    expect(container.textContent).toContain('当前为只读视图')
    expect(container.textContent).not.toContain('基本信息')
  })
})
