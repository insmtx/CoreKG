import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DocumentsPage } from '../src/v3/pages/namespace/DocumentsPage'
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

const doc = (overrides: Record<string, unknown> = {}) => ({
  id: 'doc1',
  namespace_id: 'ns1',
  source_id: null,
  title: '合同管理.pdf',
  mime_type: 'application/pdf',
  current_version_id: 1,
  status: 'active',
  created_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const version = (overrides: Record<string, unknown> = {}) => ({
  id: '1',
  version_no: 1,
  content_hash: 'h1',
  size: 1024,
  mime_type: 'application/pdf',
  content_kind: 'text',
  parse_status: 'parsed',
  index_status: 'indexed',
  status: 'active',
  parse_error: '',
  created_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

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

async function render(path = '/namespaces/ns1/docs') {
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
                path: '/namespaces/:id/docs',
                element: createElement(
                  'div',
                  null,
                  createElement(DocumentsPage),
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

async function selectFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
}

async function selectFile(input: HTMLInputElement, file: File) {
  await selectFiles(input, [file])
}

async function chooseOption(root: ParentNode, optionText: string) {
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
  body: { items: [plugin('document.tags', true), plugin('source.file', true)] },
}

const sourceFileDisabledPluginRoute: RouteStub = {
  method: 'GET',
  match: (url) => url === '/v3/namespaces/ns1/plugins',
  body: { items: [plugin('document.tags', true), plugin('source.file', false)] },
}

const listRoute = (items: unknown[], nextCursor: string | null = null): RouteStub => ({
  method: 'GET',
  match: (url) => url.startsWith('/v3/documents?'),
  body: { items, next_cursor: nextCursor },
})

const emptyListRoute = listRoute([])

const tagTreeRoute: RouteStub = {
  method: 'GET',
  match: (url) => url === '/v3/tags/tree?namespace_id=ns1',
  body: {
    groups: [
      {
        id: 'g1',
        name: '分类',
        tags: [
          { id: 't1', name: '报价' },
          { id: 't2', name: '合同' },
        ],
      },
    ],
  },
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

describe('DocumentsPage', () => {
  it('lists documents, searches with debounce into ?q= and loads more with cursor', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents?'),
        body: undefined,
      },
    ])
    // Route by query so cursor and search calls return different pages.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), init })
        const parsed = new URL(String(url), 'http://localhost')
        if (parsed.pathname === '/v3/namespaces/ns1/plugins') {
          return new Response(JSON.stringify({ items: [plugin('document.tags', true)] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (parsed.pathname === '/v3/documents') {
          if (parsed.searchParams.get('q') === '合同') {
            return new Response(
              JSON.stringify({ items: [doc({ id: 'doc1' })], next_cursor: null }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            )
          }
          if (parsed.searchParams.get('cursor') === 'cur1') {
            return new Response(
              JSON.stringify({
                items: [doc({ id: 'doc2', title: '第二份文档.pdf' })],
                next_cursor: null,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            )
          }
          return new Response(
            JSON.stringify({ items: [doc()], next_cursor: 'cur1' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    const container = await render()
    expect(container.textContent).toContain('合同管理.pdf')

    await click(buttonByText(container, '加载更多')!)
    expect(container.textContent).toContain('第二份文档.pdf')

    const search = container.querySelector<HTMLInputElement>('input[aria-label="搜索文档标题"]')
    expect(search).not.toBeNull()
    await act(() => setNativeValue(search!, '合同'))
    expect(new URLSearchParams(locationText().split('?')[1] ?? '').get('q')).toBeNull()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320))
    })
    await flush()
    expect(new URLSearchParams(locationText().split('?')[1] ?? '').get('q')).toBe('合同')
    expect(container.textContent).toContain('合同管理.pdf')
    expect(
      calls.some((call) => {
        const parsed = new URL(call.url, 'http://localhost')
        return (
          parsed.pathname === '/v3/documents' && parsed.searchParams.get('q') === '合同'
        )
      }),
    ).toBe(true)
  })

  it('shows empty state with upload action for admins', async () => {
    stubFetch([pluginRoute, emptyListRoute])
    const container = await render()
    expect(container.textContent).toContain('还没有文档')
    expect(buttonByText(container, '上传文档')).toBeDefined()
  })

  it('opens the upload modal from ?upload=1 and clears the parameter', async () => {
    stubFetch([pluginRoute, emptyListRoute])
    await render('/namespaces/ns1/docs?upload=1')
    expect(document.body.querySelector('.ant-modal-content')?.textContent).toContain('上传文档')
    expect(locationText()).not.toContain('upload=1')
  })

  it('hides upload actions and shows a read-only notice when source.file is disabled', async () => {
    stubFetch([sourceFileDisabledPluginRoute, listRoute([doc()])])
    const container = await render('/namespaces/ns1/docs?upload=1')
    expect(container.textContent).toContain('合同管理.pdf')
    expect(container.textContent).toContain('文件上传')
    expect(container.textContent).toContain('已停用')
    expect(buttonByText(container, '上传文档')).toBeUndefined()
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
  })

  it('hides the version upload action when source.file is disabled', async () => {
    stubFetch([
      sourceFileDisabledPluginRoute,
      listRoute([doc()]),
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1',
        body: { document: doc(), versions: [version()] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1/tags',
        body: { tag_ids: [] },
      },
      tagTreeRoute,
    ])
    await render('/namespaces/ns1/docs?doc=doc1')
    const drawer = document.body.querySelector('.ant-drawer-content')
    expect(drawer).not.toBeNull()
    expect(drawer!.textContent).toContain('合同管理.pdf')
    expect(drawer!.textContent).not.toContain('上传新版本')
  })

  it('uploads a document, refreshes and keeps modal errors', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'POST',
        match: (url) => url === '/v3/documents',
        body: { document: doc({ id: 'doc_new' }), version: version({ id: '9', version_no: 9 }), parse_status: 'uploaded' },
      },
      listRoute([doc()]),
    ])
    const container = await render()
    await click(buttonByText(container, '上传文档')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    expect(modal().textContent).toContain('上传文档')
    await click(buttonByText(modal(), '上传')!)
    expect(modal().textContent).toContain('请选择文件')

    const fileInput = modal().querySelector<HTMLInputElement>('input[type="file"]')!
    await selectFile(fileInput, new File(['hello'], 'a.pdf', { type: 'application/pdf' }))
    await act(() =>
      setNativeValue(modal().querySelector<HTMLInputElement>('input[aria-label="标题"]')!, '新文档'),
    )
    await click(buttonByText(modal(), '上传')!)
    const post = calls.find((call) => call.url === '/v3/documents' && call.init.method === 'POST')
    const form = post?.init.body as FormData
    expect(form.get('namespace_id')).toBe('ns1')
    expect(form.get('title')).toBe('新文档')
    expect((form.get('file') as File).name).toBe('a.pdf')
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    expect(
      calls.filter((call) => call.init.method === 'GET' && call.url.startsWith('/v3/documents?')).length,
    ).toBeGreaterThanOrEqual(2)

    stubFetch([
      pluginRoute,
      {
        method: 'POST',
        match: (url) => url === '/v3/documents',
        status: 400,
        body: { code: 'invalid_argument', message: '文件过大' },
      },
      listRoute([doc()]),
    ])
    await click(buttonByText(container, '上传文档')!)
    const modal2 = document.body.querySelector('.ant-modal-content')!
    await selectFile(
      modal2.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['hello'], 'b.pdf', { type: 'application/pdf' }),
    )
    await click(buttonByText(modal2, '上传')!)
    expect(document.body.querySelector('.ant-modal-content')?.textContent).toContain('文件过大')
  })

  it('uploads multiple files and a folder without a shared title', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'POST',
        match: (url) => url === '/v3/documents',
        body: {
          document: doc({ id: 'doc_new' }),
          version: version({ id: '9', version_no: 9 }),
          parse_status: 'uploaded',
        },
      },
      listRoute([doc()]),
    ])
    const container = await render()
    await click(buttonByText(container, '上传文档')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    await selectFiles(modal().querySelector<HTMLInputElement>('input[type="file"]')!, [
      new File(['a'], 'a.pdf', { type: 'application/pdf' }),
      new File(['b'], 'b.pdf', { type: 'application/pdf' }),
    ])
    expect(modal().textContent).toContain('a.pdf')
    expect(modal().textContent).toContain('b.pdf')
    expect(modal().querySelector('input[aria-label="标题"]')).toBeNull()
    await click(buttonByText(modal(), '上传')!)
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    const forms = calls
      .filter((call) => call.url === '/v3/documents' && call.init.method === 'POST')
      .map((call) => call.init.body as FormData)
    expect(forms.map((form) => (form.get('file') as File).name)).toEqual(['a.pdf', 'b.pdf'])
    expect(forms.every((form) => form.get('title') === null)).toBe(true)

    await click(buttonByText(container, '上传文档')!)
    const folderModal = () => document.body.querySelector('.ant-modal-content')!
    const folderInput = folderModal().querySelector<HTMLInputElement>(
      'input[aria-label="选择文件夹"]',
    )!
    const nested = new File(['c'], 'c.pdf', { type: 'application/pdf' })
    Object.defineProperty(nested, 'webkitRelativePath', { value: '资料/子目录/c.pdf' })
    await selectFiles(folderInput, [nested])
    expect(folderModal().textContent).toContain('资料/子目录/c.pdf')
    await click(buttonByText(folderModal(), '上传')!)
    const folderForm = calls
      .filter((call) => call.url === '/v3/documents' && call.init.method === 'POST')
      .at(-1)?.init.body as FormData
    expect((folderForm.get('file') as File).name).toBe('c.pdf')
  })

  it('selects folder files when File.lastModifiedDate is a read-only accessor', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'POST',
        match: (url) => url === '/v3/documents',
        body: {
          document: doc({ id: 'doc_new' }),
          version: version({ id: '9', version_no: 9 }),
          parse_status: 'uploaded',
        },
      },
      listRoute([doc()]),
    ])
    const container = await render()
    await click(buttonByText(container, '上传文档')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    const folderInput = modal().querySelector<HTMLInputElement>(
      'input[aria-label="选择文件夹"]',
    )!
    const nested = new File(['c'], 'c.pdf', { type: 'application/pdf' })
    Object.defineProperty(nested, 'webkitRelativePath', { value: '资料/子目录/c.pdf' })
    const proto = File.prototype as unknown as Record<string, unknown>
    const previous = Object.getOwnPropertyDescriptor(proto, 'lastModifiedDate')
    Object.defineProperty(proto, 'lastModifiedDate', {
      configurable: true,
      get() {
        return new Date()
      },
    })
    try {
      await selectFiles(folderInput, [nested])
      expect(modal().textContent).toContain('资料/子目录/c.pdf')
      await click(buttonByText(modal(), '上传')!)
      const form = calls
        .filter((call) => call.url === '/v3/documents' && call.init.method === 'POST')
        .at(-1)?.init.body as FormData
      expect((form.get('file') as File).name).toBe('c.pdf')
    } finally {
      if (previous === undefined) {
        delete proto.lastModifiedDate
      } else {
        Object.defineProperty(proto, 'lastModifiedDate', previous)
      }
    }
  })

  it('opens and highlights the located passage from search deep-link parameters', async () => {
    const openSpy = vi.fn()
    vi.stubGlobal('open', openSpy)
    const detailBody = {
      document: doc({ current_version_id: 1 }),
      versions: [version()],
    }
    const calls = stubFetch([
      pluginRoute,
      listRoute([doc()]),
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1',
        body: detailBody,
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1/tags',
        body: { tag_ids: [] },
      },
      tagTreeRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/doc1/passages'),
        body: {
          items: [
            {
              public_id: 'p1',
              section_no: 1,
              content: '第一部分内容',
              content_type: 'text',
              heading_path: ['第一部分'],
              page_start: 1,
              page_end: 1,
            },
            {
              public_id: 'p2',
              section_no: 2,
              content: '第二部分详细内容',
              content_type: 'text',
              heading_path: ['第二部分钻机主要部件技术性能及结构', '动力猫道'],
              page_start: 2,
              page_end: 2,
            },
          ],
          next_cursor: null,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/doc1/versions/1/preview-url'),
        body: { url: 'https://files/doc1-v1.pdf', expires_in: 300 },
      },
    ])
    await render(
      '/namespaces/ns1/docs?doc=doc1&version=1&passage=p2&block=b7&page=2',
    )
    await flush()
    const modal = document.body.querySelector('.ant-modal-content')
    expect(modal?.textContent).toContain('文档预览')
    expect(modal?.textContent).toContain('命中位置：第 2 页 · 块 b7')
    expect(modal?.textContent).toContain('标题路径：第二部分钻机主要部件技术性能及结构 / 动力猫道')
    const located = modal?.querySelector('[data-passage-id="p2"]')
    expect(located?.textContent).toContain('第二部分详细内容')
    expect(located?.textContent).toContain('命中位置')
    expect(modal?.querySelector('[data-passage-id="p1"]')?.textContent).not.toContain(
      '命中位置',
    )
    expect(
      calls.some(
        (call) =>
          call.url.startsWith('/v3/documents/doc1/passages') &&
          call.url.includes('version_id=1'),
      ),
    ).toBe(true)
    await click(buttonByText(modal!, '打开原文件')!)
    expect(openSpy).toHaveBeenCalledWith(
      'https://files/doc1-v1.pdf#page=2',
      '_blank',
      'noopener,noreferrer',
    )
  })

  it('opens ?doc= drawer with versions, preview, switch current and saves tags', async () => {
    const openSpy = vi.fn()
    vi.stubGlobal('open', openSpy)
    const detailBody = {
      document: doc(),
      versions: [
        version(),
        version({ id: '2', version_no: 2 }),
        version({ id: '3', version_no: 3, index_status: 'pending' }),
        version({ id: '4', version_no: 4, status: 'superseded' }),
      ],
    }
    const calls = stubFetch([
      pluginRoute,
      listRoute([doc()]),
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1',
        body: detailBody,
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1/tags',
        body: { tag_ids: ['t1'] },
      },
      tagTreeRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/doc1/passages'),
        body: {
          items: [
            {
              public_id: 'p1',
              section_no: 1,
              content: '解析后的文档预览内容',
              content_type: 'text',
              page_start: 1,
              page_end: 1,
            },
          ],
          next_cursor: null,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/doc1/versions/1/preview-url'),
        body: { url: 'https://files/doc1-v1.pdf', expires_in: 300 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/documents/doc1/versions/2/current',
        body: { document: doc({ current_version_id: 2 }), previous_version_id: 1 },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/documents/doc1/tags',
        body: { tag_ids: ['t1', 't2'] },
      },
      {
        method: 'DELETE',
        match: (url) => url === '/v3/documents/doc1',
        status: 204,
      },
    ])
    await render('/namespaces/ns1/docs?doc=doc1')
    const drawer = () => document.body.querySelector('.ant-drawer-content')!
    expect(drawer()).not.toBeNull()
    expect(drawer().textContent).toContain('合同管理.pdf')
    expect(drawer().textContent).toContain('报价')

    const previewButtons = Array.from(drawer().querySelectorAll('button')).filter(
      (button) => button.textContent?.replace(/\s+/g, '') === '预览',
    )
    expect(previewButtons.length).toBeGreaterThanOrEqual(1)
    await click(previewButtons[0]!)
    const previewModal = () => document.body.querySelector('.ant-modal-content')!
    expect(previewModal().textContent).toContain('文档预览')
    expect(previewModal().textContent).toContain('解析后的文档预览内容')
    expect(calls.some((call) => call.url.includes('/v3/documents/doc1/passages'))).toBe(true)
    await click(buttonByText(previewModal(), '打开原文件')!)
    expect(calls.some((call) => call.url.includes('/versions/1/preview-url'))).toBe(true)
    expect(openSpy).toHaveBeenCalledWith('https://files/doc1-v1.pdf', '_blank', 'noopener,noreferrer')
    await click(buttonByText(previewModal(), '关闭')!)

    const setCurrentButtons = Array.from(drawer().querySelectorAll('button')).filter(
      (button) => button.textContent?.replace(/\s+/g, '') === '设为当前',
    )
    expect(setCurrentButtons).toHaveLength(1)
    await click(setCurrentButtons[0]!)
    expect(calls.some((call) => call.url === '/v3/documents/doc1/versions/2/current')).toBe(true)
    expect(
      calls.filter((call) => call.init.method === 'GET' && call.url === '/v3/documents/doc1')
        .length,
    ).toBeGreaterThanOrEqual(2)

    await chooseOption(drawer(), '合同')
    await click(buttonByText(drawer(), '保存标签')!)
    const put = calls.find((call) => call.init.method === 'PUT')
    expect(put?.init.body).toBe(JSON.stringify({ tag_ids: ['t1', 't2'] }))

    await click(buttonByText(drawer(), '删除文档')!)
    const pop = document.body.querySelector('.ant-popconfirm')
    expect(pop).not.toBeNull()
    const confirm = Array.from(pop!.querySelectorAll('button')).find(
      (button) => button.textContent?.replace(/\s+/g, '') === '删除',
    )
    await click(confirm!)
    expect(calls.some((call) => call.init.method === 'DELETE' && call.url === '/v3/documents/doc1')).toBe(true)
    expect(document.body.querySelector('.ant-drawer-content')).toBeNull()
    expect(new URLSearchParams(locationText().split('?')[1] ?? '').get('doc')).toBeNull()
  })

  it('uploads a new document version from the drawer and refreshes detail', async () => {
    const calls = stubFetch([
      pluginRoute,
      listRoute([doc()]),
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1',
        body: { document: doc(), versions: [version()] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1/tags',
        body: { tag_ids: [] },
      },
      tagTreeRoute,
      {
        method: 'POST',
        match: (url) => url === '/v3/documents/doc1/versions',
        body: {
          document: doc(),
          version: version({ id: '2', version_no: 2, index_status: 'pending' }),
          parse_status: 'uploaded',
        },
      },
    ])
    await render('/namespaces/ns1/docs?doc=doc1')
    const drawer = document.body.querySelector('.ant-drawer-content')!
    const input = drawer.querySelector<HTMLInputElement>(
      'input[aria-label="选择新版本文件"]',
    )!
    await selectFile(input, new File(['v2'], 'v2.pdf', { type: 'application/pdf' }))
    await click(buttonByText(drawer, '上传新版本')!)
    const post = calls.find(
      (call) => call.init.method === 'POST' && call.url === '/v3/documents/doc1/versions',
    )
    expect((post?.init.body as FormData).get('file')).toBeTruthy()
    expect(
      calls.filter((call) => call.url === '/v3/documents/doc1' && call.init.method === 'GET').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('shows read-only tags when the tags plugin is disabled or the user is a member', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin('document.tags', false)] },
      },
      listRoute([doc()]),
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1',
        body: { document: doc(), versions: [version()] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1/tags',
        body: { tag_ids: ['t_unlisted'] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/tags/tree?namespace_id=ns1',
        status: 500,
        body: { message: 'tree down' },
      },
    ])
    await render('/namespaces/ns1/docs?doc=doc1')
    const drawer = () => document.body.querySelector('.ant-drawer-content')!
    expect(drawer().textContent).toContain('「标签与分类」已停用')
    expect(drawer().textContent).toContain('t_unlist')
    expect(buttonByText(drawer(), '保存标签')).toBeUndefined()

    setup(false)
    useNamespacePluginsStore.setState({ entries: {} })
    stubFetch([
      pluginRoute,
      listRoute([doc()]),
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1',
        body: { document: doc(), versions: [version()] },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1/tags',
        body: { tag_ids: ['t1'] },
      },
      tagTreeRoute,
    ])
    await render('/namespaces/ns1/docs?doc=doc1')
    const drawers = document.body.querySelectorAll('.ant-drawer-content')
    const last = drawers[drawers.length - 1]!
    expect(last.textContent).toContain('仅命名空间管理员可以编辑标签')
    expect(buttonByText(last, '保存标签')).toBeUndefined()
    expect(buttonByText(last, '上传文档')).toBeUndefined()
  })

  it('shows an error state when the ?doc= document cannot be loaded', async () => {
    stubFetch([
      pluginRoute,
      listRoute([doc()]),
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/missing',
        status: 404,
        body: { code: 'not_found', message: 'not found' },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/missing/tags',
        body: { tag_ids: [] },
      },
      tagTreeRoute,
    ])
    await render('/namespaces/ns1/docs?doc=missing')
    const drawer = document.body.querySelector('.ant-drawer-content')!
    expect(drawer.textContent).toContain('加载文档失败')
  })
})
