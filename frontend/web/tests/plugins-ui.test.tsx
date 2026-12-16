import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  listNamespacePlugins,
  updateNamespacePlugin,
} from '../src/api/v3/domains/plugins'
import {
  NamespaceCapabilitiesPage,
  NamespaceLayout,
} from '../src/v3/pages/namespace/NamespacePages'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'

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

function plugin(overrides: Partial<NamespacePluginResponse>): NamespacePluginResponse {
  return {
    key: 'document.tags',
    name: 'document.tags',
    version: '1.0.0',
    kinds: ['capability'],
    enabled: true,
    default_enabled: true,
    config: {},
    resource_types: [],
    ui: { entry: 'tags' },
    ...overrides,
  }
}

function setupNamespace(namespaces: Array<{ id: string; name: string; is_admin: boolean }>) {
  useNamespaceStore.setState({
    namespaces: namespaces.map((item) => ({
      id: item.id,
      name: item.name,
      description: '',
      status: 'active',
      created_at: '2026-12-15T00:00:00.000Z',
      is_admin: item.is_admin,
    })),
    currentId: namespaces[0]?.id ?? null,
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

function mount() {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  return { container, root }
}

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function render(node: ReactNode, path = '/') {
  stubMatchMedia()
  const { container, root } = mount()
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

function renderCapabilities(path = '/namespaces/ns1/capabilities') {
  return render(
    createElement(
      Routes,
      null,
      createElement(Route, {
        path: '/namespaces/:id/capabilities',
        element: createElement(NamespaceCapabilitiesPage),
      }),
    ),
    path,
  )
}

function renderLayout(path = '/namespaces/ns1') {
  return render(
    createElement(
      Routes,
      null,
      createElement(
        Route,
        { path: '/namespaces/:id', element: createElement(NamespaceLayout) },
        createElement(Route, { index: true, element: createElement('div', null, '内容') }),
      ),
    ),
    path,
  )
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

beforeEach(() => {
  localStorage.clear()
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

describe('namespace plugins UI', () => {
  it('lists and updates namespace plugins via v3 REST', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns_1/plugins',
        body: { items: [plugin({})] },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns_1/plugins/document.tags',
        body: plugin({ enabled: false }),
      },
    ])

    const list = await listNamespacePlugins('ns_1')
    expect(list.items[0]?.key).toBe('document.tags')

    const updated = await updateNamespacePlugin('ns_1', 'document.tags', { enabled: false })
    expect(updated.enabled).toBe(false)

    const put = calls.find((call) => call.init.method === 'PUT')
    expect(put?.url).toBe('/v3/namespaces/ns_1/plugins/document.tags')
    expect(JSON.parse(String(put?.init.body))).toEqual({ enabled: false })
  })

  it('renders admin cards, gates entry links by enabled, and toggles via PUT', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({ key: 'document.tags', name: 'document.tags', ui: { entry: 'tags' } }),
            plugin({
              key: 'document.qa',
              name: 'document.qa',
              enabled: false,
              ui: { entry: 'qa' },
            }),
            plugin({
              key: 'semantic.graph',
              name: 'semantic.graph',
              ui: { entry: 'graph' },
            }),
          ],
        },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/document.tags',
        body: plugin({ key: 'document.tags', name: 'document.tags', enabled: false }),
      },
    ])

    const container = await renderCapabilities()
    expect(container.textContent).toContain('document.tags')
    expect(container.textContent).toContain('document.qa')
    expect(container.textContent).toContain('已停用（数据只读）')
    expect(container.querySelector('a[href="/settings/tag-group"]')).not.toBeNull()
    expect(container.querySelector('a[href="/namespaces/ns1/docs"]')).toBeNull()
    expect(container.querySelector('a[href="/graph"]')).not.toBeNull()
    expect(container.querySelector('a[href="/graphs"]')).toBeNull()

    const toggle = container.querySelector('[role="switch"][aria-label="切换 document.tags"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
    await click(toggle!)

    const put = calls.find((call) => call.init.method === 'PUT')
    expect(put?.url).toBe('/v3/namespaces/ns1/plugins/document.tags')
    expect(JSON.parse(String(put?.init.body))).toEqual({ enabled: false })
    expect(toggle?.getAttribute('aria-checked')).toBe('false')
    expect(container.querySelector('a[href="/settings/tag-group"]')).toBeNull()
  })

  it('shows ordinary members the status without switches', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: false }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({ key: 'document.tags', name: 'document.tags', ui: { entry: 'tags' } }),
            plugin({
              key: 'document.qa',
              name: 'document.qa',
              enabled: false,
              ui: { entry: 'qa' },
            }),
          ],
        },
      },
    ])

    const container = await renderCapabilities()
    expect(container.textContent).toContain('document.tags')
    expect(container.textContent).toContain('已停用（数据只读）')
    expect(container.querySelector('[role="switch"]')).toBeNull()
  })

  it('hides the graph entry link when the graph plugin is disabled', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({
              key: 'semantic.graph',
              name: 'semantic.graph',
              enabled: false,
              ui: { entry: 'graph' },
            }),
          ],
        },
      },
    ])

    const container = await renderCapabilities()
    expect(container.textContent).toContain('已停用（数据只读）')
    expect(container.querySelector('a[href="/graph"]')).toBeNull()
  })

  it('hides the workflow nav when processing.workflow is disabled', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({
              key: 'processing.workflow',
              name: 'processing.workflow',
              enabled: false,
              ui: { entry: 'workflows' },
            }),
          ],
        },
      },
    ])

    const container = await renderLayout()
    expect(container.textContent).toContain('概览')
    expect(container.querySelector('a[href="/namespaces/ns1/workflows"]')).toBeNull()
  })

  it('keeps the workflow nav when the plugin list fails to load', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        status: 500,
        body: { code: 'internal', message: 'boom' },
      },
    ])

    const container = await renderLayout()
    expect(container.querySelector('a[href="/namespaces/ns1/workflows"]')).not.toBeNull()
  })
})
