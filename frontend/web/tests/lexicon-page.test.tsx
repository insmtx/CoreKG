import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LexiconPage } from '../src/v3/pages/namespace/LexiconPage'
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

async function render(path = '/namespaces/ns1/lexicon') {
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
                path: '/namespaces/:id/lexicon',
                element: createElement(
                  'div',
                  null,
                  createElement(LexiconPage),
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

async function setInput(root: ParentNode, label: string, value: string) {
  const input = root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  expect(input).not.toBeNull()
  await act(() => setNativeValue(input!, value))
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

const pluginRoute: RouteStub = {
  method: 'GET',
  match: (url) => url === '/v3/namespaces/ns1/plugins',
  body: { items: [plugin('retrieval.lexicon', true)] },
}

const synonym = {
  id: 's1',
  word: '税',
  description: '',
  children: [{ id: 'c1', word: 'tax' }],
  namespace_id: 'ns1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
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

describe('LexiconPage', () => {
  it('renders synonyms, writes tabs to URL and switches to terms', async () => {
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [synonym], total: 1 },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/terms?'),
        body: {
          items: [
            {
              id: 'm1',
              word: '增值税',
              description: '流转税',
              children: [],
              namespace_id: 'ns1',
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          total: 1,
        },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('税')
    expect(container.textContent).toContain('tax')
    expect(locationText()).toBe('/namespaces/ns1/lexicon')
    const termsTab = Array.from(container.querySelectorAll('[role="tab"]')).find((tab) =>
      tab.textContent?.includes('行业名词'),
    )
    await click(termsTab!)
    expect(locationText()).toBe('/namespaces/ns1/lexicon?tab=terms')
    expect(container.textContent).toContain('增值税')
    expect(container.textContent).toContain('流转税')
  })

  it('forbids members', async () => {
    setup(false)
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [], total: 0 },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('仅命名空间管理员可以管理词表')
    expect(buttonByText(container, '新建同义词')).toBeUndefined()
  })

  it('creates a synonym with trimmed, non-empty, deduped children and shows conflicts', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/synonyms',
        body: synonym,
      },
    ])
    const container = await render()
    await click(buttonByText(container, '新建同义词')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    await setInput(modal(), '词语', '税')
    await setInput(modal(), '同义词 1', 'tax')
    await click(buttonByText(modal(), '添加同义词')!)
    await setInput(modal(), '同义词 2', ' tax ')
    await click(buttonByText(modal(), '添加同义词')!)
    await setInput(modal(), '同义词 3', 'tariff')
    await click(buttonByText(modal(), '保存')!)
    const post = calls.find((call) => call.url === '/v3/lexicon/synonyms' && call.init.method === 'POST')
    expect(post?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', word: '税', child_words: ['tax', 'tariff'] }),
    )

    useNamespacePluginsStore.setState({ entries: {} })
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/synonyms',
        status: 409,
        body: { message: '词语已存在' },
      },
    ])
    const second = await render()
    await click(buttonByText(second, '新建同义词')!)
    const modal2 = document.body.querySelector('.ant-modal-content')!
    await setInput(modal2, '词语', '税')
    await click(buttonByText(modal2, '保存')!)
    expect(document.body.querySelector('.ant-modal-content')?.textContent).toContain('词语已存在')
  })

  it('edits and deletes a synonym', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [synonym], total: 1 },
      },
      {
        method: 'PATCH',
        match: (url) => url === '/v3/lexicon/synonyms/s1',
        body: { ...synonym, word: '税务' },
      },
      {
        method: 'DELETE',
        match: (url) => url.startsWith('/v3/lexicon/synonyms/s1?'),
      },
    ])
    const container = await render()
    await click(buttonByText(container, '编辑')!)
    const modal = document.body.querySelector('.ant-modal-content')!
    await setInput(modal, '词语', '税务')
    await click(buttonByText(modal, '保存')!)
    expect(calls.find((call) => call.init.method === 'PATCH')?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', word: '税务', child_words: ['tax'] }),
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
          call.init.method === 'DELETE' &&
          call.url === '/v3/lexicon/synonyms/s1?namespace_id=ns1',
      ),
    ).toBe(true)
  })

  it('creates and edits a term', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/terms?'),
        body: { items: [], total: 0 },
      },
    ])
    const container = await render('/namespaces/ns1/lexicon?tab=terms')
    await click(buttonByText(container, '新建名词')!)
    const modal = document.body.querySelector('.ant-modal-content')!
    await setInput(modal, '词语', '增值税')
    await setInput(modal, '说明', '流转税')
    await click(buttonByText(modal, '保存')!)
    expect(
      calls.find((call) => call.url === '/v3/lexicon/terms' && call.init.method === 'POST')
        ?.init.body,
    ).toBe(JSON.stringify({ namespace_id: 'ns1', word: '增值税', description: '流转税' }))
  })

  it('shows notice and hides writes when retrieval.lexicon is disabled', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [plugin('retrieval.lexicon', false)] },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [synonym], total: 1 },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('「词表」已停用')
    expect(container.textContent).toContain('前往能力与插件')
    expect(container.textContent).toContain('税')
    expect(buttonByText(container, '新建同义词')).toBeUndefined()
    expect(buttonByText(container, '智能录入')).toBeUndefined()
    expect(buttonByText(container, '编辑')).toBeUndefined()
    expect(buttonByText(container, '删除')).toBeUndefined()
  })

  it('closes the smart import modal when retrieval.lexicon becomes disabled', async () => {
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [synonym], total: 1 },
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

  it('shows the import button on both tabs when the plugin is enabled', async () => {
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/terms?'),
        body: { items: [], total: 0 },
      },
    ])
    const container = await render()
    expect(buttonByText(container, '智能录入')).not.toBeUndefined()

    const termsTab = Array.from(container.querySelectorAll('[role="tab"]')).find((tab) =>
      tab.textContent?.includes('行业名词'),
    )
    await click(termsTab!)
    expect(buttonByText(container, '智能录入')).not.toBeUndefined()
  })

  it('smart imports terms through the terms preview and bulk endpoints', async () => {
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/terms?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/terms/import/preview',
        body: {
          items: [
            { word: '增值税', description: '流转税', status: 'ready' },
            {
              word: '所得税',
              description: '',
              status: 'invalid',
              reason: 'lexicon_description_invalid',
            },
            {
              word: '增值税',
              description: '重复',
              status: 'duplicate',
              reason: 'lexicon_word_exists',
            },
          ],
          total: 3,
        },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/terms/bulk',
        body: { created: 1 },
      },
    ])
    const container = await render('/namespaces/ns1/lexicon?tab=terms')
    await click(buttonByText(container, '智能录入')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    expect(modal().textContent).toContain('智能录入行业名词')
    await setTextArea(modal(), '增值税：流转税\n所得税：')
    await click(buttonByText(modal(), '识别')!)

    const preview = calls.find((call) => call.url === '/v3/lexicon/terms/import/preview')
    expect(preview?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '增值税：流转税\n所得税：' }),
    )
    expect(modal().textContent).toContain('流转税')
    expect(modal().textContent).toContain('说明不合法')
    expect(modal().textContent).toContain('词语已存在')

    await click(buttonByText(modal(), '导入 1 条')!)
    const bulk = calls.find((call) => call.url === '/v3/lexicon/terms/bulk')
    expect(bulk?.init.body).toBe(
      JSON.stringify({
        namespace_id: 'ns1',
        items: [{ word: '增值税', description: '流转税' }],
      }),
    )
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    expect(
      calls.filter(
        (call) =>
          call.init.method === 'GET' && call.url.startsWith('/v3/lexicon/terms?'),
      ).length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('previews pasted synonyms and imports only ready items', async () => {
    const previewBody = {
      items: [
        { word: '税', child_words: ['tax', 'tariff'], status: 'ready' },
        { word: '费', child_words: ['fee'], status: 'duplicate', reason: 'lexicon_word_exists' },
        { word: '', child_words: [], status: 'invalid', reason: 'lexicon_word_invalid' },
      ],
      total: 3,
    }
    const calls = stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/synonyms/import/preview',
        body: previewBody,
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/synonyms/bulk',
        body: { created: 1 },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '智能录入')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    expect(modal().textContent).toContain('智能录入同义词')
    expect(buttonByText(modal(), '上传文件')).not.toBeUndefined()
    await setTextArea(modal(), '税: tax, tariff')
    await click(buttonByText(modal(), '识别')!)

    const preview = calls.find((call) => call.url === '/v3/lexicon/synonyms/import/preview')
    expect(preview?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '税: tax, tariff' }),
    )
    expect(modal().textContent).toContain('已存在')
    expect(modal().textContent).toContain('无效')
    expect(modal().textContent).toContain('词语已存在')
    expect(modal().textContent).toContain('词语不合法')

    await click(buttonByText(modal(), '导入 1 条')!)
    const bulk = calls.find((call) => call.url === '/v3/lexicon/synonyms/bulk')
    expect(bulk?.init.body).toBe(
      JSON.stringify({
        namespace_id: 'ns1',
        items: [{ word: '税', child_words: ['tax', 'tariff'] }],
      }),
    )
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    expect(
      calls.filter(
        (call) =>
          call.init.method === 'GET' && call.url.startsWith('/v3/lexicon/synonyms?'),
      ).length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('clears the previous preview and hides confirm when re-extraction fails', async () => {
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/synonyms/import/preview',
        body: {
          items: [{ word: '税', child_words: ['tax'], status: 'ready' }],
          total: 1,
        },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '智能录入')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    await setTextArea(modal(), '税: tax')
    await click(buttonByText(modal(), '识别')!)
    expect(buttonByText(modal(), '导入 1 条')).not.toBeUndefined()

    stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/synonyms/import/preview',
        status: 400,
        body: { message: '识别服务不可用' },
      },
    ])
    await click(buttonByText(modal(), '识别')!)
    expect(modal().textContent).toContain('识别失败：识别服务不可用')
    expect(buttonByText(modal(), '导入 1 条')).toBeUndefined()
    expect(modal().textContent).not.toContain('识别结果')
  })

  it('keeps the import modal open and shows the error when preview fails', async () => {
    stubFetch([
      pluginRoute,
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/lexicon/synonyms?'),
        body: { items: [], total: 0 },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/lexicon/synonyms/import/preview',
        status: 400,
        body: { message: '文本无法解析' },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '智能录入')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    await setTextArea(modal(), '???')
    await click(buttonByText(modal(), '识别')!)
    expect(document.body.querySelector('.ant-modal-content')).not.toBeNull()
    expect(document.body.querySelector('.ant-modal-content')?.textContent).toContain(
      '识别失败：文本无法解析',
    )
  })
})
