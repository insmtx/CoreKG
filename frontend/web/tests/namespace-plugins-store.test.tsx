import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isPluginEnabled,
  useNamespacePluginsStore,
} from '../src/v3/namespace/plugins'
import { PluginRoute } from '../src/v3/plugins/PluginRoute'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import { initTestI18n } from './i18n'
import i18n from '../src/locales'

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

function plugin(overrides: Partial<NamespacePluginResponse>): NamespacePluginResponse {
  return {
    key: 'document.tags',
    name: 'document.tags',
    version: '1.0.0',
    kinds: ['capability'],
    enabled: true,
    default_enabled: true,
    config: {},
    config_schema: { type: "object", properties: {}, additionalProperties: false },
    resource_types: [],
    ui: { entry: 'tags' },
    ...overrides,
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

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  useNamespacePluginsStore.setState({ entries: {} })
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
  await i18n.changeLanguage('zh-CN')
})

afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

describe('namespace plugin store', () => {
  it('loads plugins once for concurrent callers', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin({})] },
      },
    ])
    await Promise.all([
      useNamespacePluginsStore.getState().load('ns1'),
      useNamespacePluginsStore.getState().load('ns1'),
    ])
    expect(calls).toHaveLength(1)
    const entry = useNamespacePluginsStore.getState().entries.ns1
    expect(entry?.items[0]?.key).toBe('document.tags')
    expect(entry?.loaded).toBe(true)
  })

  it('updates a plugin after a successful toggle', async () => {
    useNamespacePluginsStore.setState({
      entries: {
        ns1: {
          items: [plugin({})],
          loading: false,
          loaded: true,
          error: null,
          saving: {},
          configSaving: {},
          rowErrors: {},
        },
      },
    })
    const calls = stubFetch([
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/document.tags',
        body: plugin({ enabled: false }),
      },
    ])
    const ok = await useNamespacePluginsStore
      .getState()
      .toggle('ns1', 'document.tags', false)
    expect(ok).toBe(true)
    expect(calls[0]?.init.body).toBe(JSON.stringify({ enabled: false }))
    const entry = useNamespacePluginsStore.getState().entries.ns1
    expect(entry?.items[0]?.enabled).toBe(false)
    expect(entry?.saving['document.tags']).toBe(false)
    expect(isPluginEnabled(entry?.items ?? [], 'document.tags')).toBe(false)
  })

  it('saves plugin config on success and keeps configSaving cleared', async () => {
    useNamespacePluginsStore.setState({
      entries: {
        ns1: {
          items: [plugin({ config: { chain: ['plaintext'] } })],
          loading: false,
          loaded: true,
          error: null,
          saving: {},
          configSaving: {},
          rowErrors: {},
        },
      },
    })
    const calls = stubFetch([
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/document.tags',
        body: plugin({ config: { chain: ['mineru'] } }),
      },
    ])
    const ok = await useNamespacePluginsStore
      .getState()
      .saveConfig('ns1', 'document.tags', { chain: ['mineru'] })
    expect(ok).toBe(true)
    expect(calls[0]?.init.body).toBe(JSON.stringify({ config: { chain: ['mineru'] } }))
    const entry = useNamespacePluginsStore.getState().entries.ns1
    expect(entry?.items[0]?.config).toEqual({ chain: ['mineru'] })
    expect(entry?.configSaving['document.tags']).toBe(false)
    expect(entry?.rowErrors['document.tags']).toBeUndefined()
  })

  it('keeps old config and records row error when config save fails', async () => {
    useNamespacePluginsStore.setState({
      entries: {
        ns1: {
          items: [plugin({ config: { chain: ['plaintext'] } })],
          loading: false,
          loaded: true,
          error: null,
          saving: {},
          configSaving: {},
          rowErrors: {},
        },
      },
    })
    stubFetch([
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/document.tags',
        status: 500,
        body: { message: '保存失败' },
      },
    ])
    const ok = await useNamespacePluginsStore
      .getState()
      .saveConfig('ns1', 'document.tags', { chain: ['excel'] })
    expect(ok).toBe(false)
    const entry = useNamespacePluginsStore.getState().entries.ns1
    expect(entry?.items[0]?.config).toEqual({ chain: ['plaintext'] })
    expect(entry?.items[0]?.enabled).toBe(true)
    expect(entry?.rowErrors['document.tags']).toContain('保存失败')
    expect(entry?.configSaving['document.tags']).toBe(false)
  })

  it('keeps state and records a row error when toggle fails', async () => {
    useNamespacePluginsStore.setState({
      entries: {
        ns1: {
          items: [plugin({})],
          loading: false,
          loaded: true,
          error: null,
          saving: {},
          configSaving: {},
          rowErrors: {},
        },
      },
    })
    stubFetch([
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/document.tags',
        status: 500,
        body: { message: 'boom' },
      },
    ])
    const ok = await useNamespacePluginsStore
      .getState()
      .toggle('ns1', 'document.tags', false)
    expect(ok).toBe(false)
    const entry = useNamespacePluginsStore.getState().entries.ns1
    expect(entry?.items[0]?.enabled).toBe(true)
    expect(entry?.rowErrors['document.tags']).toContain('boom')
  })
})

describe('PluginRoute', () => {
  it('shows a disabled explanation instead of children and links admins to capabilities', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin({ enabled: false })] },
      },
    ])
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/tags',
          element: createElement(
            PluginRoute,
            { pluginKey: 'document.tags' },
            createElement('div', null, 'child-content'),
          ),
        }),
      ),
      '/namespaces/ns1/tags',
    )
    expect(container.textContent).not.toContain('child-content')
    expect(container.textContent).toContain('已停用')
    expect(container.querySelector('a[href="/namespaces/ns1/capabilities"]')).not.toBeNull()
  })

  it('renders children when disabled is explicitly allowed', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin({ key: 'source.database', enabled: false, ui: { entry: 'database' } })] },
      },
    ])
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/database',
          element: createElement(
            PluginRoute,
            { pluginKey: 'source.database', allowDisabled: true },
            createElement('div', null, 'child-content'),
          ),
        }),
      ),
      '/namespaces/ns1/database',
    )
    expect(container.textContent).toContain('child-content')
  })
})
