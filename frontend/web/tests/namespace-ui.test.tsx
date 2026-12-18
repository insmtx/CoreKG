import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { numericId } from '../src/api/v3/legacy-ids'
import { createNamespace } from '../src/api/v3/domains/namespaces'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import {
  NamespaceListPage,
  NamespaceOverviewPage,
  NamespaceSettingsPage,
  NamespaceSourcesPage,
} from '../src/v3/pages/namespace/NamespacePages'
import i18n from '../src/locales'
import Tag from '../src/pages/settings/Tag'
import TagGroup from '../src/pages/settings/TagGroup'
import Synonym from '../src/pages/settings/Synonym'
import IndustryTerm from '../src/pages/settings/IndustryTerm'
import SettingsSidebar from '../src/pages/settings/SettingsSidebar'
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

function plugin(overrides: Partial<NamespacePluginResponse>): NamespacePluginResponse {
  return {
    key: 'source.file',
    name: 'source.file',
    version: '1.0.0',
    kinds: ['source'],
    enabled: true,
    default_enabled: true,
    config: {},
    config_schema: { type: "object", properties: {}, additionalProperties: false },
    resource_types: [],
    ...overrides,
  }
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

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  const target = text.replace(/\s+/g, '')
  return Array.from(root.querySelectorAll('button')).find(
    (button) => button.textContent?.replace(/\s+/g, '') === target,
  )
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
  resetNamespaceStore()
  useNamespacePluginsStore.setState({ entries: {} })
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

  it('localizes the namespace list page and renders the create modal', async () => {
    setupNamespace([])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces',
        body: { items: [] },
      },
    ])
    await i18n.changeLanguage('en-US')
    try {
      const english = await render(createElement(NamespaceListPage), '/namespaces')
      await flush()
      expect(english.textContent).toContain('Namespaces')
      expect(english.textContent).toContain('New namespace')
      expect(english.textContent).toContain('No namespaces yet. Create one to get started.')
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
    const chinese = await render(createElement(NamespaceListPage), '/namespaces')
    await flush()
    expect(chinese.textContent).toContain('命名空间')
    expect(chinese.textContent).toContain('新建命名空间')
    expect(chinese.textContent).toContain('还没有命名空间，先创建一个')
  })

  it('creates a namespace from the modal with only a name and opens it', async () => {
    setupNamespace([])
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces',
        body: { items: [] },
      },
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
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, { path: '/namespaces', element: createElement(NamespaceListPage) }),
        createElement(Route, {
          path: '/namespaces/:id/overview',
          element: createElement(LocationProbe),
        }),
      ),
      '/namespaces',
    )
    await flush()
    const openButton = buttonByText(container, '新建命名空间')
    expect(openButton).toBeDefined()
    await click(openButton!)
    expect(document.body.querySelector('.ant-modal-content')?.textContent).toContain('新建命名空间')

    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="名称"]')
    expect(input).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setValue?.call(input, '产品知识')
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const confirm = document.body.querySelector<HTMLButtonElement>(
      '.ant-modal-footer .ant-btn-primary',
    )
    expect(confirm).not.toBeNull()
    await click(confirm!)
    await flush()

    const post = calls.find((call) => call.init.method === 'POST')
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init.body))).toEqual({ name: '产品知识' })
    expect(useNamespaceStore.getState().currentId).toBe('ns_new')
    expect(useNamespaceStore.getState().namespaces.map((item) => item.id)).toContain('ns_new')
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/namespaces/ns_new/overview',
    )
  })

  it('shows search, recent activity, enabled capabilities and admin actions on overview', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    const routes = [
      {
        method: 'GET',
        match: (url: string) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({
              key: 'document.tags',
              enabled: true,
              kinds: ['capability'],
              ui: { entry: 'tags' },
            }),
            plugin({
              key: 'semantic.graph',
              enabled: true,
              kinds: ['capability'],
              ui: { entry: 'graph' },
            }),
            plugin({
              key: 'document.qa',
              enabled: false,
              kinds: ['capability'],
              ui: { entry: 'qa' },
            }),
            plugin({ key: 'source.file', enabled: true }),
          ],
        },
      },
      {
        method: 'GET',
        match: (url: string) => url.startsWith('/v3/documents?namespace_id=ns1'),
        body: {
          items: [
            {
              id: 'doc1',
              namespace_id: 'ns1',
              source_id: null,
              title: '产品手册',
              mime_type: 'application/pdf',
              current_version_id: 1,
              status: 'active',
              created_at: '2026-12-15T00:00:00.000Z',
            },
          ],
          next_cursor: null,
        },
      },
      {
        method: 'GET',
        match: (url: string) => url.startsWith('/v3/chat/sessions?'),
        body: {
          items: [
            {
              public_id: 'sess1',
              title: '如何配置？',
              updated_at: '2026-12-15T00:00:00.000Z',
            },
          ],
          next_cursor: null,
        },
      },
    ]
    stubFetch(routes)
    const admin = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/overview',
          element: createElement(NamespaceOverviewPage),
        }),
        createElement(Route, {
          path: '/namespaces/:id/search',
          element: createElement(LocationProbe),
        }),
      ),
      '/namespaces/ns1/overview',
    )
    await flush()
    expect(admin.querySelector('input[aria-label="搜索本命名空间的知识，或输入问题"]')).not.toBeNull()
    expect(admin.textContent).toContain('最近文档')
    expect(admin.textContent).toContain('产品手册')
    expect(admin.querySelector('a[href="/namespaces/ns1/docs?doc=doc1"]')).not.toBeNull()
    expect(admin.textContent).toContain('最近问答')
    expect(admin.textContent).toContain('如何配置？')
    expect(
      admin.querySelector('a[href="/namespaces/ns1/search?tab=ask&session=sess1"]'),
    ).not.toBeNull()
    expect(buttonByText(admin, '上传文档')).toBeDefined()
    expect(admin.textContent).toContain('已启用能力')
    expect(admin.textContent).toContain('标签与分类')
    expect(admin.textContent).toContain('语义图谱')
    expect(admin.textContent).not.toContain('问答对')
    expect(buttonByText(admin, '管理能力与插件')).toBeDefined()
    const settingsButton = buttonByText(admin, '命名空间设置')
    expect(settingsButton).toBeDefined()
    const askButton = buttonByText(admin, '提问')
    expect(askButton).toBeDefined()
    await click(askButton!)
    expect(admin.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/namespaces/ns1/search?tab=ask',
    )

    setupNamespace([{ id: 'ns1', name: '一', is_admin: false }])
    stubFetch(routes)
    const member = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/overview',
          element: createElement(NamespaceOverviewPage),
        }),
      ),
      '/namespaces/ns1/overview',
    )
    await flush()
    expect(buttonByText(member, '命名空间设置')).toBeUndefined()
    expect(buttonByText(member, '上传文档')).toBeUndefined()
    expect(buttonByText(member, '管理能力与插件')).toBeDefined()
    expect(member.textContent).not.toContain('标签与分类')
    expect(member.textContent).toContain('语义图谱')
  })

  it('marks disabled source types and shows empty source states by role', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({ key: 'source.file', enabled: true }),
            plugin({ key: 'source.manual', enabled: false }),
          ],
        },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/sources?namespace_id=ns1',
        body: {
          items: [
            {
              id: 's1',
              namespace_id: 'ns1',
              source_type: 'manual',
              name: '手工资料',
              status: 'active',
            },
            {
              id: 's2',
              namespace_id: 'ns1',
              source_type: 'file',
              name: '上传资料',
              status: 'active',
            },
          ],
        },
      },
    ])
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/sources',
          element: createElement(NamespaceSourcesPage),
        }),
      ),
      '/namespaces/ns1/sources',
    )
    await flush()
    expect(container.textContent).toContain('可用来源类型：文件上传')
    const rows = Array.from(container.querySelectorAll('tr'))
    expect(rows.find((row) => row.textContent?.includes('手工资料'))?.textContent).toContain(
      '来源类型已停用',
    )
    expect(rows.find((row) => row.textContent?.includes('上传资料'))?.textContent).not.toContain(
      '来源类型已停用',
    )

    useNamespacePluginsStore.setState({ entries: {} })
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({ key: 'source.file', enabled: false }),
            plugin({ key: 'source.manual', enabled: false }),
          ],
        },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/sources?namespace_id=ns1',
        body: { items: [] },
      },
    ])
    const adminEmpty = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/sources',
          element: createElement(NamespaceSourcesPage),
        }),
      ),
      '/namespaces/ns1/sources',
    )
    await flush()
    expect(adminEmpty.textContent).toContain('尚未启用来源插件')
    expect(adminEmpty.querySelector('a[href="/namespaces/ns1/capabilities"]')).not.toBeNull()

    setupNamespace([{ id: 'ns1', name: '一', is_admin: false }])
    const memberEmpty = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/sources',
          element: createElement(NamespaceSourcesPage),
        }),
      ),
      '/namespaces/ns1/sources',
    )
    await flush()
    expect(memberEmpty.textContent).toContain('联系命名空间管理员启用来源插件')
    expect(memberEmpty.querySelector('a[href="/namespaces/ns1/capabilities"]')).toBeNull()
  })

  it('clears the current namespace and navigates to the namespace list after archiving', async () => {
    setupNamespace([
      { id: 'ns1', name: '一', is_admin: true },
      { id: 'ns2', name: '二', is_admin: true },
    ])
    stubFetch([
      {
        method: 'DELETE',
        match: (url) => url === '/v3/namespaces/ns1',
        status: 204,
      },
    ])
    const container = await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/settings',
          element: createElement(NamespaceSettingsPage),
        }),
        createElement(Route, { path: '/namespaces', element: createElement(LocationProbe) }),
      ),
      '/namespaces/ns1/settings',
    )
    await flush()
    const archive = buttonByText(container, '归档')
    expect(archive).toBeDefined()
    await click(archive!)
    const confirm = document.body.querySelector<HTMLButtonElement>(
      '.ant-popconfirm-buttons .ant-btn-primary',
    )
    expect(confirm).not.toBeNull()
    await click(confirm!)
    await flush()
    expect(useNamespaceStore.getState().namespaces.map((item) => item.id)).toEqual(['ns2'])
    expect(useNamespaceStore.getState().currentId).toBe('ns2')
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/namespaces')
  })
})
