import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { numericId } from '../src/api/v3/legacy-ids'
import { createNamespace } from '../src/api/v3/domains/namespaces'
import { useNamespaceStore } from '../src/v3/namespace/store'
import Tag from '../src/pages/settings/Tag'
import TagGroup from '../src/pages/settings/TagGroup'
import Synonym from '../src/pages/settings/Synonym'
import IndustryTerm from '../src/pages/settings/IndustryTerm'
import SettingsSidebar from '../src/pages/settings/SettingsSidebar'
import SettingLayout from '../src/pages/settings/layout'
import SidebarWrapper, {
  EExpandableStatus,
} from '../src/components/Layout/SidebarWrapper'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'
import { initTestI18n } from './i18n'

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

function resetNamespaceStore() {
  useNamespaceStore.setState({
    namespaces: [],
    currentId: null,
    loaded: false,
    loading: false,
  })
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
  await act(async () => {})
  return container
}

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

beforeEach(() => {
  localStorage.clear()
  resetNamespaceStore()
  useLocalStore.setState({ token: 'token', userInfo: { id: '', name: '', avatar: '', uinId: '' }, uinList: [] })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  resetNamespaceStore()
})

describe('namespace UI', () => {
  it('sends only the name when creating a namespace', async () => {
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/namespaces',
        body: {
          id: 'ns_new',
          name: '产品知识',
          description: '',
          status: 'active',
          created_at: '2026-12-15T00:00:00.000Z',
          is_admin: true,
        },
      },
    ])

    const created = await createNamespace({ name: '产品知识' })

    expect(created.id).toBe('ns_new')
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ name: '产品知识' })
  })

  it('scopes list and search requests to the selected namespace', async () => {
    setupNamespace([
      { id: 'ns_1', name: '一', is_admin: true },
      { id: 'ns_2', name: '二', is_admin: false },
    ])
    useNamespaceStore.getState().setCurrent('ns_2')

    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/tree'),
        body: { items: [] },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/retrieval/query',
        body: { mode: 'fast', degraded: [], took_ms: 1, items: [] },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tags?'),
        body: { items: [], total: 0 },
      },
    ])

    await send('forest.ListFile', {
      forest_id: numericId('ns_2'),
      limit: 10,
      offset: 0,
    })
    await send('kesearch.ForestSearchDoc', {
      forest_id: numericId('ns_2'),
      text: '合同',
    })
    await send('forest.ListResourceTag', { limit: 10, offset: 0 })

    const tree = new URL(calls[0]!.url, 'http://localhost')
    expect(tree.pathname).toBe('/v3/documents/tree')
    expect(tree.searchParams.get('namespace_id')).toBe('ns_2')

    const search = calls.find((call) => call.url === '/v3/retrieval/query')!
    expect(JSON.parse(String(search.init.body))).toMatchObject({
      namespace_ids: ['ns_2'],
      query: '合同',
    })

    const tags = calls.find((call) => call.url.startsWith('/v3/tags?'))!
    expect(new URL(tags.url, 'http://localhost').searchParams.get('namespace_id')).toBe('ns_2')
  })

  it('hides tag and lexicon management from namespace members', async () => {
    setupNamespace([{ id: 'ns_1', name: '一', is_admin: false }])
    for (const page of [TagGroup, Tag, Synonym, IndustryTerm]) {
      const container = await render(createElement(page))
      expect(container.textContent).toContain('没有权限')
    }
  })

  it('removes basic config from the user dropdown', async () => {
    useLocalStore.setState({
      token: 'token',
      userInfo: {
        id: 'u1',
        name: '张三',
        avatar: '',
        uinId: 1,
      },
      uinList: [
        {
          id: '1',
          role: 'sys_employee',
          uinName: '张三',
          companyName: '示例组织',
          companyStatus: 'active',
          subjectType: 'company',
          subjectId: '1',
          uinStatus: 'active',
        },
      ],
    })
    stubMatchMedia()
    const { container, root } = mount()
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(
            App,
            null,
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
                SidebarWrapper,
                {
                  expandableStatus: EExpandableStatus.EXPAND,
                  updateExpandableStatus: () => {},
                },
                createElement('div', null, 'content'),
              ),
            ),
          ),
        ),
      )
    })
    const trigger = container.querySelector('[title="张三"]')
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {})
    expect(document.body.textContent).not.toContain('基础配置')
  })

  it('hides organization settings from ordinary users', async () => {
    useLocalStore.setState({
      token: 'token',
      userInfo: { id: 'u1', name: '成员', avatar: '', uinId: 1 },
      uinList: [
        {
          id: '1',
          role: 'sys_employee',
          uinName: '成员',
          companyName: '示例组织',
          companyStatus: 'active',
          subjectType: 'company',
          subjectId: '1',
          uinStatus: 'active',
        },
      ],
    })
    stubMatchMedia()
    const container = await render(
      createElement(SettingsSidebar),
      '/settings/organization',
    )
    expect(
      container.querySelector('a[href="/settings/organization"]'),
    ).toBeNull()
    expect(
      container.querySelector('a[href="/settings/personnel"]'),
    ).toBeNull()
  })

  it('hides namespace settings entries for ordinary members', async () => {
    setupNamespace([{ id: 'ns_1', name: '一', is_admin: false }])
    const container = await render(createElement(SettingsSidebar), '/settings/tag')
    expect(container.querySelector('a[href="/settings/tag-group"]')).toBeNull()
    expect(container.querySelector('a[href="/settings/tag"]')).toBeNull()
    expect(container.querySelector('a[href="/settings/synonym"]')).toBeNull()
    expect(container.querySelector('a[href="/settings/industry-term"]')).toBeNull()
  })

  it('removes tag and lexicon entries from the settings sidebar for admins', async () => {
    setupNamespace([{ id: 'ns_1', name: '一', is_admin: true }])
    const container = await render(createElement(SettingsSidebar), '/settings/tag')
    expect(container.querySelector('a[href="/settings/tag-group"]')).toBeNull()
    expect(container.querySelector('a[href="/settings/tag"]')).toBeNull()
    expect(container.querySelector('a[href="/settings/synonym"]')).toBeNull()
    expect(container.querySelector('a[href="/settings/industry-term"]')).toBeNull()
  })

  it('shows the empty state when the namespace has no plugins', async () => {
    await initTestI18n()
    setupNamespace([{ id: 'ns_1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns_1/plugins',
        body: { items: [] },
      },
    ])
    const { NamespaceCapabilitiesPage } = await import(
      '../src/v3/pages/namespace/NamespacePages'
    )
    const { Routes, Route } = await import('react-router-dom')
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/capabilities',
          element: createElement(NamespaceCapabilitiesPage),
        }),
      ),
      '/namespaces/ns_1/capabilities',
    )
    for (let index = 0; index < 8; index += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
    expect(container.textContent).toContain('该命名空间暂无能力插件')
  })

  it('denies direct legacy tag settings routes to ordinary members', async () => {
    setupNamespace([{ id: 'ns_1', name: '一', is_admin: false }])
    useLocalStore.setState({
      token: 'token',
      userInfo: { id: 'u1', name: '成员', avatar: '', uinId: 1 },
      uinList: [
        {
          id: '1',
          role: 'sys_employee',
          uinName: '成员',
          companyName: '示例组织',
          companyStatus: 'active',
          subjectType: 'company',
          subjectId: '1',
          uinStatus: 'active',
        },
      ],
    })
    const { Routes, Route } = await import('react-router-dom')
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/settings/tag',
          element: createElement(SettingLayout),
        }),
        createElement(Route, { path: '*', element: createElement('div', null, 'root') }),
      ),
      '/settings/tag',
    )
    expect(container.textContent).not.toContain('标签')
  })

  it('creates the default namespace page route in the router table', async () => {
    const { routeObjects } = await import('../src/router')
    const paths: string[] = []
    const walk = (routes: typeof routeObjects, parent = '') => {
      for (const route of routes) {
        const path = route.path ?? ''
        const full = path.startsWith('/')
          ? path
          : [parent.replace(/\/$/, ''), path].filter(Boolean).join('/')
        paths.push(`/${full.replace(/^\//, '')}`)
        if (route.children) walk(route.children, `/${full.replace(/^\//, '')}`)
      }
    }
    walk(routeObjects)
    expect(paths).toContain('/namespaces')
    expect(paths).toContain('/namespaces/:id/settings')
  })
})
