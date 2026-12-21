import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TagsPage } from '../src/v3/pages/namespace/TagsPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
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
      if (route === undefined) throw new Error(`unexpected request: ${init.method} ${url}`)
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
    config_schema: { type: 'object', properties: {}, additionalProperties: false },
    resource_types: [],
  }
}

function setup(admin = true) {
  useNamespaceStore.setState({
    namespaces: [
      {
        id: 'ns1',
        name: '一',
        description: '',
        status: 'active',
        created_at: '2026-12-15T00:00:00.000Z',
        is_admin: admin,
      },
    ],
    currentId: 'ns1',
    loaded: true,
    loading: false,
  })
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
  const getComputedStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getComputedStyle(element))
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
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function render(path = '/namespaces/ns1/tags') {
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
          ),
        ),
      ),
    )
  })
  await flush()
  return container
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

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  const target = text.replace(/\s+/g, '')
  return Array.from(root.querySelectorAll('button')).find(
    (button) => button.textContent?.replace(/\s+/g, '') === target,
  )
}

function setNativeValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

async function setTextArea(root: ParentNode, value: string) {
  const textarea = root.querySelector<HTMLTextAreaElement>('textarea')
  expect(textarea).not.toBeNull()
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set
  await act(() => {
    setter?.call(textarea, value)
    textarea!.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function uploadFile(root: ParentNode, name: string) {
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')
  expect(input).not.toBeNull()
  const file = new File(['产品分类：报价'], name, { type: 'text/csv' })
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(() => {
    input!.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
}

async function chooseOption(
  root: ParentNode,
  selectorText: string,
  optionText: string,
) {
  const selector = root.querySelector<HTMLElement>('.ant-select-selector')
  expect(selector).not.toBeNull()
  await act(() => {
    selector?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  await flush()
  const option = Array.from(
    document.querySelectorAll<HTMLElement>('.ant-select-item-option'),
  ).find((item) => item.textContent?.includes(optionText))
  expect(option).toBeDefined()
  await click(option!)
}

const pluginRoute: RouteStub = {
  method: 'GET',
  match: (url) => url === '/v3/namespaces/ns1/plugins',
  body: { items: [plugin('document.tags', true)] },
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  setup()
  useNamespacePluginsStore.setState({ entries: {} })
  useLocalStore.setState({
    token: 'token',
    userInfo: { id: '', name: '', avatar: '', uinId: '' },
    uinList: [],
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('TagsPage', () => {
  it('renders groups and writes the tab to the URL', async () => {
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: {
          items: [
            { id: 'g1', name: '产品分类', namespace_id: 'ns1', created_at: '2026-01-01T00:00:00.000Z' },
          ],
          total: 1,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tags?'),
        body: {
          items: [
            {
              id: 't1',
              name: '报价',
              group_id: 'g1',
              group_name: '产品分类',
              namespace_id: 'ns1',
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          total: 1,
        },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('产品分类')
    expect(locationText()).toBe('/namespaces/ns1/tags')

    const tagsTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (tab) => tab.textContent?.replace(/\s+/g, '') === '标签',
    )
    await click(tagsTab!)
    expect(locationText()).toBe('/namespaces/ns1/tags?tab=tags')
    expect(container.textContent).toContain('报价')
  })

  it('forbids members', async () => {
    setup(false)
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: { items: [], total: 0 },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('仅命名空间管理员可以管理标签与分类')
    expect(buttonByText(container, '新建分类')).toBeUndefined()
  })

  it('creates a group and refreshes, and shows conflict inside the modal', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: {
          items: [
            { id: 'g1', name: '产品分类', namespace_id: 'ns1', created_at: '2026-01-01T00:00:00.000Z' },
          ],
          total: 1,
        },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/tag-groups',
        body: { id: 'g2', name: '新分类', namespace_id: 'ns1', created_at: '2026-01-02T00:00:00.000Z' },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/tag-groups?conflict=1',
        status: 409,
        body: { message: '分类已存在' },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '新建分类')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    await act(() => {
      const input = modal().querySelector<HTMLInputElement>('input[aria-label="名称"]')!
      setNativeValue(input, '新分类')
    })
    await click(buttonByText(modal(), '保存')!)
    expect(calls.filter((call) => call.init.method === 'POST')).toHaveLength(1)
    expect(
      calls.find((call) => call.init.method === 'POST')?.init.body,
    ).toBe(JSON.stringify({ namespace_id: 'ns1', name: '新分类' }))
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    expect(
      calls.filter(
        (call) =>
          call.init.method === 'GET' &&
          call.url.startsWith('/v3/tag-groups?') &&
          call.url.includes('limit=10'),
      ).length,
    ).toBeGreaterThanOrEqual(2)

    // Conflict is injected via a second POST URL used by the modal test stub.
    useNamespacePluginsStore.setState({ entries: {} })
    const conflictCalls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/tag-groups',
        status: 409,
        body: { message: '分类已存在' },
      },
    ])
    const second = await render()
    await click(buttonByText(second, '新建分类')!)
    const modal2 = document.body.querySelector('.ant-modal-content')!
    await act(() => {
      const input = modal2.querySelector<HTMLInputElement>('input[aria-label="名称"]')!
      setNativeValue(input, '重复分类')
    })
    await click(buttonByText(modal2, '保存')!)
    expect(conflictCalls.some((call) => call.init.method === 'POST')).toBe(true)
    expect(document.body.querySelector('.ant-modal-content')?.textContent).toContain('分类已存在')
  })

  it('edits and deletes a group', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: {
          items: [
            { id: 'g1', name: '产品分类', namespace_id: 'ns1', created_at: '2026-01-01T00:00:00.000Z' },
          ],
          total: 1,
        },
      },
      {
        method: 'PATCH',
        match: (url) => url === '/v3/tag-groups/g1',
        body: { id: 'g1', name: '新名称', namespace_id: 'ns1', created_at: '2026-01-01T00:00:00.000Z' },
      },
      {
        method: 'DELETE',
        match: (url) => url.startsWith('/v3/tag-groups/g1?'),
      },
    ])
    const container = await render()
    await click(buttonByText(container, '编辑')!)
    const modal = document.body.querySelector('.ant-modal-content')!
    const input = modal.querySelector<HTMLInputElement>('input[aria-label="名称"]')!
    expect(input.value).toBe('产品分类')
    await act(() => setNativeValue(input, '新名称'))
    await click(buttonByText(modal, '保存')!)
    expect(calls.find((call) => call.init.method === 'PATCH')?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', name: '新名称' }),
    )
    await click(buttonByText(container, '删除')!)
    const pop = document.body.querySelector('.ant-popconfirm')
    expect(pop).not.toBeNull()
    const confirm = Array.from(pop!.querySelectorAll('button')).find(
      (button) => button.textContent?.replace(/\s+/g, '') === '删除',
    )
    await click(confirm!)
    expect(
      calls.some(
        (call) =>
          call.init.method === 'DELETE' && call.url === '/v3/tag-groups/g1?namespace_id=ns1',
      ),
    ).toBe(true)
  })

  it('creates a tag with a selected group', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: {
          items: [
            { id: 'g1', name: '产品分类', namespace_id: 'ns1', created_at: '2026-01-01T00:00:00.000Z' },
          ],
          total: 1,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tags?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/tags',
        body: {
          id: 't2',
          name: '新标签',
          group_id: 'g1',
          group_name: '产品分类',
          namespace_id: 'ns1',
          created_at: '2026-01-02T00:00:00.000Z',
        },
      },
    ])
    const container = await render('/namespaces/ns1/tags?tab=tags')
    await click(buttonByText(container, '新建标签')!)
    const modal = document.body.querySelector('.ant-modal-content')!
    await act(() => {
      const input = modal.querySelector<HTMLInputElement>('input[aria-label="名称"]')!
      setNativeValue(input, '新标签')
    })
    await chooseOption(modal, 'group', '产品分类')
    await click(buttonByText(modal, '保存')!)
    expect(calls.find((call) => call.url === '/v3/tags' && call.init.method === 'POST')?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', name: '新标签', group_id: 'g1' }),
    )
  })

  it('smart imports tags from text and file and refreshes list and groups', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: {
          items: [
            { id: 'g1', name: '产品分类', namespace_id: 'ns1', created_at: '2026-01-01T00:00:00.000Z' },
          ],
          total: 1,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tags?'),
        body: {
          items: [
            {
              id: 't1',
              name: '报价',
              group_id: 'g1',
              group_name: '产品分类',
              namespace_id: 'ns1',
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          total: 1,
        },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/tags/import/preview',
        body: {
          items: [
            { group: '产品分类', name: '报价', status: 'ready' },
            {
              group: '产品分类',
              name: '报价',
              status: 'duplicate',
              reason: 'tag_name_exists',
            },
            {
              group: '产品分类',
              name: '',
              status: 'invalid',
              reason: 'tag_name_invalid',
            },
          ],
          total: 3,
        },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/tags/bulk',
        body: { created: 1 },
      },
    ])
    const container = await render('/namespaces/ns1/tags?tab=tags')
    await click(buttonByText(container, '智能录入')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    expect(modal().textContent).toContain('智能录入标签')

    await setTextArea(modal(), '产品分类：报价')
    await click(buttonByText(modal(), '识别')!)
    const preview = calls.find((call) => call.url === '/v3/tags/import/preview')
    expect(preview?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '产品分类：报价' }),
    )
    expect(modal().textContent).toContain('所属分类')
    expect(modal().textContent).toContain('标签')
    expect(modal().textContent).toContain('标签已存在')
    expect(modal().textContent).toContain('标签名称不合法')

    await uploadFile(modal(), 'tags.csv')
    const filePreview = calls.filter((call) => call.url === '/v3/tags/import/preview').at(-1)
    const form = filePreview?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('namespace_id')).toBe('ns1')
    expect(((form as FormData).get('file') as File).name).toBe('tags.csv')

    await click(buttonByText(modal(), '导入 1 条')!)
    const bulk = calls.find((call) => call.url === '/v3/tags/bulk')
    expect(bulk?.init.body).toBe(
      JSON.stringify({
        namespace_id: 'ns1',
        items: [{ group: '产品分类', name: '报价' }],
      }),
    )
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    expect(
      calls.filter((call) => call.init.method === 'GET' && call.url.startsWith('/v3/tags?')).length,
    ).toBeGreaterThanOrEqual(2)
    expect(
      calls.filter(
        (call) =>
          call.init.method === 'GET' &&
          call.url.startsWith('/v3/tag-groups?') &&
          call.url.includes('limit=100'),
      ).length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('shows notice and hides writes when document.tags is disabled', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin('document.tags', false)] },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: {
          items: [
            { id: 'g1', name: '产品分类', namespace_id: 'ns1', created_at: '2026-01-01T00:00:00.000Z' },
          ],
          total: 1,
        },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('「标签与分类」已停用')
    expect(container.textContent).toContain('前往能力与插件')
    expect(container.textContent).toContain('产品分类')
    expect(buttonByText(container, '新建分类')).toBeUndefined()
    expect(buttonByText(container, '智能录入')).toBeUndefined()
    expect(buttonByText(container, '编辑')).toBeUndefined()
    expect(buttonByText(container, '删除')).toBeUndefined()
  })

  it('closes the smart import modal when document.tags becomes disabled', async () => {
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/tag-groups?'),
        body: { items: [], total: 0 },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '智能录入')!)
    expect(document.body.querySelector('.ant-modal-content')).not.toBeNull()

    await act(() => {
      const entries = useNamespacePluginsStore.getState().entries
      const entry = entries.ns1!
      useNamespacePluginsStore.setState({
        entries: {
          ...entries,
          ns1: {
            ...entry,
            items: entry.items.map((item) => ({ ...item, enabled: false })),
          },
        },
      })
    })
    await flush()

    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
  })
})
