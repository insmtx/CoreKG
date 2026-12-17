import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { GraphSummary } from '../src/api/v3/domains/graph'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGraph, listGraphs } from '../src/api/v3/domains/graph'
import { graphPath } from '../src/v3/pages/graph/paths'
import { GraphListPage } from '../src/v3/pages/graph/GraphListPage'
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

function graph(overrides: Partial<GraphSummary> = {}): GraphSummary {
  return {
    public_id: 'g1',
    name: '供应链图谱',
    description: '描述',
    status: 'active',
    namespace_id: 'ns1',
    ontology: { public_id: 'o1', version: 1 },
    created_at: '2026-12-15T00:00:00.000Z',
    updated_at: '2026-12-15T00:00:00.000Z',
    ...overrides,
  }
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

function LocationProbe() {
  const location = useLocation()
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  )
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

async function renderListPage() {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/namespaces/ns1/graph'] },
        createElement(
          App,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/namespaces/:id/graph',
              element: createElement(
                'div',
                null,
                createElement(GraphListPage),
                createElement(LocationProbe),
              ),
            }),
            createElement(Route, {
              path: '/namespaces/:id/graph/detail',
              element: createElement(LocationProbe),
            }),
          ),
        ),
      ),
    )
  })
  await flush()
  return container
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

describe('namespace scoped graph', () => {
  it('scopes graph list and create APIs to a namespace and builds namespaced paths', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs?namespace_id=ns1',
        body: { items: [] },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/graphs',
        body: graph({ public_id: 'g2' }),
      },
    ])

    await listGraphs('ns1')
    await createGraph({ name: 'g', namespaceId: 'ns1' })

    expect(calls[0]?.url).toBe('/v3/graphs?namespace_id=ns1')
    expect(JSON.parse(String(calls[1]?.init.body))).toMatchObject({
      name: 'g',
      namespace_id: 'ns1',
    })
    expect(graphPath('ns1', 'detail', 'g1')).toBe('/namespaces/ns1/graph/detail?id=g1')
    expect(graphPath('ns1', 'edit', 'g1')).toBe('/namespaces/ns1/graph/edit?id=g1')
    expect(graphPath('ns1', 'search', 'g1')).toBe(
      '/namespaces/ns1/graph/search-relationship?id=g1',
    )
    expect(graphPath('ns1', 'list')).toBe('/namespaces/ns1/graph')
  })

  it('renders namespaced graph links and sends namespace_id when creating a graph', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs?namespace_id=ns1',
        body: { items: [graph()] },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/graphs',
        body: graph({ public_id: 'g2', name: '新图谱' }),
      },
    ])
    const container = await renderListPage()

    expect(calls[0]?.url).toBe('/v3/graphs?namespace_id=ns1')
    expect(
      container.querySelector('a[href="/namespaces/ns1/graph/detail?id=g1"]'),
    ).not.toBeNull()
    expect(
      container.querySelector('a[href="/namespaces/ns1/graph/edit?id=g1"]'),
    ).not.toBeNull()
    expect(
      container.querySelector(
        'a[href="/namespaces/ns1/graph/search-relationship?id=g1"]',
      ),
    ).not.toBeNull()

    const openButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('新建知识图谱'),
    )
    expect(openButton).toBeDefined()
    await act(async () => {
      openButton?.click()
    })
    await flush()

    const input = document.querySelector<HTMLInputElement>(
      'input[placeholder="例如：供应链图谱"]',
    )
    expect(input).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setValue?.call(input, '新图谱')
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const confirm = document.querySelector<HTMLButtonElement>(
      '.ant-modal-footer .ant-btn-primary',
    )
    await act(async () => {
      confirm?.click()
    })
    await flush()

    const post = calls.find((call) => call.init.method === 'POST')
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init.body))).toMatchObject({
      name: '新图谱',
      namespace_id: 'ns1',
    })
    expect(
      document.body.querySelector('[data-testid="location"]')?.textContent,
    ).toBe('/namespaces/ns1/graph/detail?id=g2')
  })
})
