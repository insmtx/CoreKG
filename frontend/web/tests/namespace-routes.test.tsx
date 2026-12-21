import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  type RouteObject,
} from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse, NamespaceResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { routeObjects } from '../src/router'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import {
  LegacyGraphRedirect,
  LegacyNamespaceRedirect,
  LegacyProjectRedirect,
} from '../src/v3/shell/LegacyRedirects'
import { TagsPage } from '../src/v3/pages/namespace/TagsPage'
import SettingLayout from '../src/pages/settings/layout'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'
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

function setupNamespace(options: { admin?: boolean; currentId?: string | null } = {}) {
  const currentId = options.currentId === undefined ? 'ns1' : options.currentId
  useNamespaceStore.setState({
    namespaces: [namespace('ns1', '一', options.admin ?? true), namespace('ns2', '二', true)],
    currentId,
    loaded: true,
    loading: false,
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

async function render(node: ReactNode, path: string) {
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

function flatten(routes: RouteObject[], parent = ''): string[] {
  return routes.flatMap((route) => {
    const path = route.path ?? ''
    const full = path.startsWith('/')
      ? path
      : [parent.replace(/\/$/, ''), path].filter(Boolean).join('/')
    const current = `/${full.replace(/^\//, '')}`
    return [current, ...flatten(route.children ?? [], current)]
  })
}

function findRoute(routes: RouteObject[], targetPath: string): RouteObject | undefined {
  for (const route of routes) {
    if (route.path === targetPath) return route
    const nested = findRoute(route.children ?? [], targetPath)
    if (nested !== undefined) return nested
  }
  return undefined
}

function locationText(): string {
  return document.body.querySelector('[data-testid="location"]')?.textContent ?? ''
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  useNamespaceStore.setState({
    namespaces: [],
    currentId: null,
    loaded: false,
    loading: false,
  })
  useNamespacePluginsStore.setState({ entries: {} })
  useLocalStore.setState({
    token: 'token',
    userInfo: { id: 'u1', name: '张三', avatar: '', uinId: 1 },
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

describe('namespace routes and legacy redirects', () => {
  it('registers namespaced pages and moves legacy settings paths out of SettingLayout', () => {
    const paths = new Set(flatten(routeObjects))
    for (const expected of [
      '/namespaces/:id/tags',
      '/namespaces/:id/lexicon',
      '/namespaces/:id/graph',
      '/namespaces/:id/graph/detail',
      '/namespaces/:id/graph/edit',
      '/namespaces/:id/graph/search-relationship',
      '/namespaces/:id/excel',
      '/namespaces/:id/qa',
      '/namespaces/:id/search',
      '/docs',
      '/docs/*',
      '/settings/tag-group',
      '/settings/tag',
      '/settings/synonym',
      '/settings/industry-term',
    ]) {
      expect(paths, `missing route ${expected}`).toContain(expected)
    }
    const settingsRoute = findRoute(routeObjects, 'settings')
    expect(settingsRoute).toBeDefined()
    const childPaths = (settingsRoute?.children ?? []).map((route) => route.path ?? '')
    expect(childPaths).not.toContain('tag-group')
    expect(childPaths).not.toContain('tag')
    expect(childPaths).not.toContain('synonym')
    expect(childPaths).not.toContain('industry-term')
  })

  it('redirects legacy tag settings routes to the current namespace tab', async () => {
    setupNamespace()
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/settings/tag-group',
          element: createElement(LegacyNamespaceRedirect, { section: 'tags', tab: 'groups' }),
        }),
        createElement(Route, {
          path: '/namespaces/:id/tags',
          element: createElement(LocationProbe),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/settings/tag-group',
    )
    expect(locationText()).toBe('/namespaces/ns1/tags?tab=groups')
  })

  it('redirects legacy tag settings routes to namespace list with notice when no namespace is selected', async () => {
    setupNamespace({ currentId: null })
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/settings/tag-group',
          element: createElement(LegacyNamespaceRedirect, { section: 'tags', tab: 'groups' }),
        }),
        createElement(Route, {
          path: '/namespaces/:id/tags',
          element: createElement(LocationProbe),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/settings/tag-group',
    )
    expect(locationText()).toBe('/namespaces')
    expect(document.body.textContent).toContain('请先选择一个命名空间')
  })

  it('resolves a legacy graph detail id to its owning namespace', async () => {
    setupNamespace()
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs/g1',
        body: {
          public_id: 'g1',
          name: '图谱',
          description: '',
          status: 'active',
          namespace_id: 'ns2',
          ontology: { public_id: 'o1', version: 1 },
          created_at: '2026-12-15T00:00:00.000Z',
          updated_at: '2026-12-15T00:00:00.000Z',
        },
      },
    ])
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, { path: '/graph/*', element: createElement(LegacyGraphRedirect) }),
        createElement(Route, {
          path: '/namespaces/:id/graph/detail',
          element: createElement(LocationProbe),
        }),
        createElement(Route, {
          path: '/namespaces/:id/graph',
          element: createElement(LocationProbe),
        }),
      ),
      '/graph/detail?id=g1',
    )
    expect(locationText()).toBe('/namespaces/ns2/graph/detail?id=g1')
  })

  it('falls back to the current namespace graph page with notice when graph resolution fails', async () => {
    setupNamespace()
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs/g1',
        status: 500,
        body: { message: 'graph failed' },
      },
    ])
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, { path: '/graph/*', element: createElement(LegacyGraphRedirect) }),
        createElement(Route, {
          path: '/namespaces/:id/graph/detail',
          element: createElement(LocationProbe),
        }),
        createElement(Route, {
          path: '/namespaces/:id/graph',
          element: createElement(LocationProbe),
        }),
      ),
      '/graph/detail?id=g1',
    )
    expect(locationText()).toBe('/namespaces/ns1/graph')
    expect(document.body.textContent).toContain('未能确定图谱所属命名空间')
  })

  it('renders namespace tags tabs and writes the selected tab to the URL', async () => {
    setupNamespace({ admin: true })
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin('document.tags', true)] },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups'),
        body: { items: [], total: 0 },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tags?'),
        body: { items: [], total: 0 },
      },
    ])
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/tags',
          element: createElement(
            'div',
            null,
            createElement(TagsPage),
            createElement(LocationProbe),
          ),
        }),
      ),
      '/namespaces/ns1/tags',
    )
    expect(container.textContent).toContain('标签分类')
    expect(container.textContent).toContain('新建分类')
    const tagsTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (tab) => tab.textContent?.trim() === '标签',
    )
    expect(tagsTab).toBeDefined()
    await click(tagsTab!)
    expect(locationText()).toBe('/namespaces/ns1/tags?tab=tags')
  })

  it('shows the disabled plugin page instead of legacy tag tables when document.tags is disabled', async () => {
    setupNamespace({ admin: true })
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin('document.tags', false)] },
      },
    ])
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/tags',
          element: createElement(TagsPage),
        }),
      ),
      '/namespaces/ns1/tags',
    )
    expect(container.textContent).toContain('已停用')
    expect(container.textContent).not.toContain('新建分类')
  })

  it('resolves a legacy project id to its namespace search Q&A page', async () => {
    setupNamespace()
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/chat/projects/p1',
        body: {
          public_id: 'p1',
          name: '项目',
          namespace_ids: ['ns2'],
          created_at: '2026-12-17T00:00:00.000Z',
          updated_at: '2026-12-17T00:00:00.000Z',
        },
      },
    ])
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/project/:id/*',
          element: createElement(LegacyProjectRedirect),
        }),
        createElement(Route, {
          path: '/namespaces/:id/search',
          element: createElement(LocationProbe),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/project/p1/files',
    )
    expect(locationText()).toBe('/namespaces/ns2/search?tab=ask&project=p1')
  })

  it('falls back to the current namespace search Q&A page with a warning when a legacy project is missing', async () => {
    setupNamespace()
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/chat/projects/p1',
        status: 404,
        body: { message: 'not found' },
      },
    ])
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/project/:id/*',
          element: createElement(LegacyProjectRedirect),
        }),
        createElement(Route, {
          path: '/namespaces/:id/search',
          element: createElement(LocationProbe),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/project/p1',
    )
    expect(locationText()).toBe('/namespaces/ns1/search?tab=ask')
    expect(document.body.textContent).toContain(
      '未找到原项目，已进入当前命名空间的检索问答',
    )
  })

  it('redirects a legacy project without a current namespace to the namespace list', async () => {
    setupNamespace({ currentId: null })
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/chat/projects/p1',
        status: 404,
        body: { message: 'not found' },
      },
    ])
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/project/:id/*',
          element: createElement(LegacyProjectRedirect),
        }),
        createElement(Route, {
          path: '/namespaces/:id/search',
          element: createElement(LocationProbe),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/project/p1',
    )
    expect(locationText()).toBe('/namespaces')
    expect(document.body.textContent).toContain('请先选择一个命名空间')
  })

  it('redirects legacy docs routes to the current namespace documents page', async () => {
    setupNamespace()
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/docs/*',
          element: createElement(LegacyNamespaceRedirect, { section: 'docs' }),
        }),
        createElement(Route, {
          path: '/namespaces/:id/docs',
          element: createElement(LocationProbe),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/docs/detail/123/file/456',
    )
    expect(locationText()).toBe('/namespaces/ns1/docs')
  })

  it('redirects legacy docs routes to the namespace list with notice when no namespace is selected', async () => {
    setupNamespace({ currentId: null })
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/docs/detail/:id',
          element: createElement(LegacyNamespaceRedirect, { section: 'docs' }),
        }),
        createElement(Route, {
          path: '/namespaces/:id/docs',
          element: createElement(LocationProbe),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/docs/detail/123',
    )
    expect(locationText()).toBe('/namespaces')
    expect(document.body.textContent).toContain('请先选择一个命名空间')
  })

  it('does not apply namespace admin handling to legacy paths in SettingLayout', async () => {
    setupNamespace({ admin: false })
    await render(
      createElement(
        Routes,
        null,
        createElement(
          Route,
          { path: '/settings', element: createElement(SettingLayout) },
          createElement(Route, {
            path: 'tag',
            element: createElement('div', { 'data-testid': 'legacy-settings-probe' }, 'legacy'),
          }),
        ),
      ),
      '/settings/tag',
    )
    expect(document.body.querySelector('[data-testid="legacy-settings-probe"]')).not.toBeNull()
  })
})
