import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse, NamespaceResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import AppLayout from '../src/pages/app/layout'
import { currentNamespaceId, useNamespaceStore } from '../src/v3/namespace/store'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { NamespaceLayout } from '../src/v3/pages/namespace/NamespacePages'
import useLocalStore from '../src/stores/local'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import { initTestI18n } from './i18n'

function plugin(key: string, enabled: boolean): NamespacePluginResponse {
  return {
    key,
    name: key,
    version: '1.0.0',
    kinds: ['capability'],
    enabled,
    default_enabled: true,
    config: {},
    config_schema: { type: "object", properties: {}, additionalProperties: false },
    resource_types: [],
    stage: false,
    inputs: [],
    outputs: [],
  }
}

function namespace(id: string, name: string, isAdmin: boolean): NamespaceResponse {
  return {
    id,
    name,
    description: '',
    status: 'active',
    created_at: '2026-12-15T00:00:00.000Z',
    is_admin: isAdmin,
  }
}

type FetchOptions = {
  plugins?: NamespacePluginResponse[]
  pluginsStatus?: number
  pluginCalls?: () => number
}

function stubFetch(options: FetchOptions = {}) {
  let callCount = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      callCount += 1
      options.pluginCalls = () => callCount
      if (String(url).startsWith('/v3/namespaces/') && String(url).endsWith('/plugins')) {
        const status = options.pluginsStatus ?? 200
        return new Response(
          JSON.stringify(
            status === 200
              ? { items: options.plugins ?? [] }
              : { message: 'boom' },
          ),
          { status, headers: { 'content-type': 'application/json' } },
        )
      }
      if (String(url) === '/v3/namespaces') {
        return new Response(
          JSON.stringify({ items: [], nextCursor: null }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error(`unexpected request: ${url}`)
    }),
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

function LocationProbe() {
  const location = useLocation()
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  )
}

let firstSeenNamespace: string | undefined

function SyncProbe() {
  if (firstSeenNamespace === undefined) firstSeenNamespace = currentNamespaceId()
  return createElement(
    'div',
    { 'data-testid': 'sync-probe' },
    currentNamespaceId() ?? '',
  )
}

async function renderShell(path: string, children?: ReactNode) {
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
          createElement(
            App,
            null,
            createElement(
              Routes,
              null,
              createElement(
                Route,
                { path: '/', element: createElement(AppLayout) },
                createElement(
                  Route,
                  { path: 'namespaces/:id', element: createElement(NamespaceLayout) },
                  createElement(Route, {
                    index: true,
                    element: createElement(LocationProbe),
                  }),
                  createElement(Route, {
                    path: 'docs',
                    element: children ?? createElement(LocationProbe),
                  }),
                  createElement(Route, {
                    path: '*',
                    element: createElement(LocationProbe),
                  }),
                ),
                createElement(Route, {
                  path: 'namespaces',
                  element: createElement(LocationProbe),
                }),
              ),
            ),
          ),
        ),
      ),
    )
  })
  await flush()
  return container
}

function setupNamespaces(admin: boolean) {
  useNamespaceStore.setState({
    namespaces: [namespace('ns1', '一', admin), namespace('ns2', '二', admin)],
    currentId: 'ns1',
    loaded: true,
    loading: false,
  })
}

function sidebarHrefs(): string[] {
  return Array.from(document.body.querySelectorAll('a')).map(
    (link) => link.getAttribute('href') ?? '',
  )
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  firstSeenNamespace = undefined
  useNamespacePluginsStore.setState({ entries: {} })
  setupNamespaces(true)
  useLocalStore.setState({
    token: 'token',
    userInfo: { id: 'u1', name: '张三', avatar: '', uinId: 1 },
    uinList: [],
  })
  window.innerWidth = 1440
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  window.innerWidth = 1024
})

describe('V3Shell', () => {
  it('renders plugin-driven admin navigation and hides disabled or legacy entries', async () => {
    stubFetch({
      plugins: [
        plugin('document.tags', true),
        plugin('semantic.graph', false),
        plugin('source.database', true),
      ],
    })
    await renderShell('/namespaces/ns1/overview')
    const hrefs = sidebarHrefs()
    expect(hrefs).toContain('/namespaces/ns1/overview')
    expect(hrefs).toContain('/namespaces/ns1/sources')
    expect(hrefs).toContain('/namespaces/ns1/docs')
    expect(hrefs).toContain('/namespaces/ns1/search')
    expect(hrefs).toContain('/namespaces/ns1/tags')
    expect(hrefs).toContain('/namespaces/ns1/database')
    // workflows is always present, even without a processing.workflow plugin
    expect(hrefs).toContain('/namespaces/ns1/workflows')
    expect(hrefs).toContain('/namespaces/ns1/capabilities')
    expect(hrefs).toContain('/namespaces/ns1/settings')
    expect(hrefs).not.toContain('/namespaces/ns1/graph')
    expect(hrefs).not.toContain('/settings/tag-group')
    expect(hrefs).not.toContain('/graph')
  })

  it('hides admin-only links from members', async () => {
    setupNamespaces(false)
    stubFetch({
      plugins: [
        plugin('document.tags', true),
        plugin('retrieval.lexicon', true),
        plugin('source.database', true),
      ],
    })
    await renderShell('/namespaces/ns1/overview')
    const hrefs = sidebarHrefs()
    expect(hrefs).toContain('/namespaces/ns1/database')
    expect(hrefs).not.toContain('/namespaces/ns1/tags')
    expect(hrefs).not.toContain('/namespaces/ns1/lexicon')
    expect(hrefs).not.toContain('/namespaces/ns1/settings')
  })

  it('keeps kernel links and retries when plugin loading fails', async () => {
    let pluginRequests = 0
    stubFetch({ pluginsStatus: 500 })
    const originalFetch = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (String(url).endsWith('/plugins')) pluginRequests += 1
        return await originalFetch(url, init)
      }),
    )
    await renderShell('/namespaces/ns1/overview')
    const hrefs = sidebarHrefs()
    expect(hrefs).toContain('/namespaces/ns1/overview')
    expect(hrefs).toContain('/namespaces/ns1/workflows')
    expect(hrefs).not.toContain('/namespaces/ns1/tags')
    expect(pluginRequests).toBe(1)
    const retry = Array.from(document.body.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('重试'),
    )
    expect(retry).toBeDefined()
    await act(async () => {
      retry?.click()
    })
    await flush()
    expect(pluginRequests).toBe(2)
  })

  it('syncs the namespace store before mounting a direct namespace route', async () => {
    useNamespaceStore.setState({
      namespaces: [namespace('ns1', '一', true), namespace('ns2', '二', true)],
      currentId: 'ns1',
      loaded: true,
      loading: false,
    })
    stubFetch({ plugins: [] })
    await renderShell('/namespaces/ns2/docs', createElement(SyncProbe))
    expect(firstSeenNamespace).toBe('ns2')
    expect(
      document.body.querySelector('[data-testid="sync-probe"]')?.textContent,
    ).toBe('ns2')
  })

  it('opens the navigation drawer on narrow screens and closes it with Escape', async () => {
    window.innerWidth = 768
    stubFetch({ plugins: [plugin('document.tags', true)] })
    await renderShell('/namespaces/ns1/overview')
    const menu = document.body.querySelector(
      'button[aria-label="打开导航菜单"]',
    ) as HTMLButtonElement | null
    expect(menu).not.toBeNull()
    await act(async () => {
      menu?.click()
    })
    await flush()
    expect(document.body.textContent).toContain('命名空间导航')
    expect(document.body.querySelector('.ant-drawer-open')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    await flush()
    expect(document.body.querySelector('.ant-drawer-open')).toBeNull()
    expect(document.activeElement).toBe(menu)
  })

  it('navigates pages from the command palette', async () => {
    stubFetch({
      plugins: [plugin('document.tags', true)],
    })
    await renderShell('/namespaces/ns1/overview')
    const search = document.body.querySelector(
      'button[aria-label="搜索页面或命名空间"]',
    ) as HTMLButtonElement | null
    expect(search).not.toBeNull()
    await act(async () => {
      search?.click()
    })
    await flush()
    const input = document.body.querySelector(
      'input[placeholder="输入页面、命名空间或文档名称"]',
    ) as HTMLInputElement | null
    expect(input).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set
    await act(async () => {
      if (input !== null && setter !== undefined) {
        setter.call(input, '文档')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await flush()
    const item = Array.from(document.body.querySelectorAll('button')).find(
      (button) =>
        button.textContent?.trim() === '文档' &&
        button.closest('.ant-modal') !== null,
    )
    expect(item).toBeDefined()
    await act(async () => {
      item?.click()
    })
    await flush()
    expect(document.body.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/namespaces/ns1/docs',
    )
  })
})
