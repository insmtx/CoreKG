import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QaPage } from '../src/v3/pages/namespace/QaPage'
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

function setup() {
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
}

const pair = (overrides: Record<string, unknown> = {}) => ({
  id: 'p1',
  question: '如何退款？',
  answer: '在订单页点击退款按钮。',
  source_from: 'manul_import',
  enabled: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  sub_questions: [{ id: 'sq1', question: '旧子问题', created_at: '2026-01-01T00:00:00.000Z' }],
  ...overrides,
})

function listBody(
  items: unknown[],
  total = items.length,
  offset = 0,
  limit = 20,
) {
  return { items, total, offset, limit }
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

async function render(path = '/namespaces/ns1/qa') {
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
                path: '/namespaces/:id/qa',
                element: createElement(
                  'div',
                  null,
                  createElement(QaPage),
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

function rowByText(root: ParentNode, text: string): HTMLTableRowElement {
  const row = Array.from(root.querySelectorAll<HTMLTableRowElement>('tbody tr')).find(
    (item) => item.textContent?.includes(text),
  )
  expect(row).toBeDefined()
  return row!
}

async function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  await act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

async function selectFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
}

const pluginRoute = (enabled = true): RouteStub => ({
  method: 'GET',
  match: (url) => url === '/v3/namespaces/ns1/plugins',
  body: { items: [plugin('document.qa', enabled)] },
})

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

describe('QaPage', () => {
  it('lists pairs with source labels and searches with debounce into ?q=', async () => {
    const calls = stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([pair()], 1),
      },
    ])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), init })
        const parsed = new URL(String(url), 'http://localhost')
        if (parsed.pathname === '/v3/namespaces/ns1/plugins') {
          return new Response(JSON.stringify({ items: [plugin('document.qa', true)] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (parsed.pathname === '/v3/qa-pairs') {
          if (parsed.searchParams.get('q') === '退款') {
            return new Response(JSON.stringify(listBody([pair({ id: 'p2', question: '退款多久到账？' })])), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          return new Response(
            JSON.stringify(
              listBody([
                pair(),
                pair({ id: 'p3', question: '发票怎么开？', source_from: 'file_import' }),
              ], 2),
            ),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    const container = await render()
    expect(container.textContent).toContain('如何退款？')
    expect(container.textContent).toContain('手动新建')
    expect(container.textContent).toContain('文件导入')
    expect(container.textContent).toContain('共 2 条')

    const search = container.querySelector<HTMLInputElement>(
      'input[aria-label="搜索问题或答案"]',
    )!
    await setInput(search, '退款')
    expect(new URLSearchParams(locationText().split('?')[1] ?? '').get('q')).toBeNull()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320))
    })
    await flush()
    expect(new URLSearchParams(locationText().split('?')[1] ?? '').get('q')).toBe('退款')
    expect(
      calls.some((call) => {
        const parsed = new URL(call.url, 'http://localhost')
        return parsed.pathname === '/v3/qa-pairs' && parsed.searchParams.get('q') === '退款'
      }),
    ).toBe(true)
  })

  it('creates a pair with dynamic sub questions and validates required fields', async () => {
    const calls = stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([]),
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/qa-pairs',
        body: pair({ id: 'p_new' }),
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('还没有问答对')
    const openButtons = Array.from(container.querySelectorAll('button')).filter(
      (button) => button.textContent?.replace(/\s+/g, '') === '新建问答对',
    )
    await click(openButtons[0]!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    expect(modal().textContent).toContain('新建问答对')
    await click(buttonByText(modal(), '保存')!)
    expect(modal().textContent).toContain('请输入问题')
    await setInput(modal().querySelector<HTMLInputElement>('input[aria-label="问题"]')!, '怎么开票')
    await click(buttonByText(modal(), '保存')!)
    expect(modal().textContent).toContain('请输入答案')
    await setInput(modal().querySelector<HTMLTextAreaElement>('textarea[aria-label="答案"]')!, '在财务页申请')
    await click(buttonByText(modal(), '添加子问题')!)
    await setInput(
      modal().querySelector<HTMLInputElement>('input[aria-label="子问题 1"]')!,
      '发票抬头怎么填',
    )
    await click(buttonByText(modal(), '保存')!)
    const post = calls.find((call) => call.init.method === 'POST')
    expect(JSON.parse(String(post?.init.body))).toEqual({
      namespace_id: 'ns1',
      question: '怎么开票',
      answer: '在财务页申请',
      sub_questions: ['发票抬头怎么填'],
    })
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
  })

  it('edits a pair preserving existing sub question ids and toggles deletion flags', async () => {
    const calls = stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([pair()]),
      },
      {
        method: 'PATCH',
        match: (url) => url === '/v3/qa-pairs/p1',
        body: pair({ question: '如何申请退款？' }),
      },
    ])
    const container = await render()
    const row = rowByText(container, '如何退款？')
    await click(buttonByText(row, '编辑')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    const existing = modal().querySelector<HTMLInputElement>('input[aria-label="子问题 1"]')!
    expect(existing.value).toBe('旧子问题')
    await setInput(modal().querySelector<HTMLInputElement>('input[aria-label="问题"]')!, '如何申请退款？')
    await click(modal().querySelector('button[aria-label="删除子问题 1"]')!)
    await click(buttonByText(modal(), '添加子问题')!)
    await setInput(
      modal().querySelector<HTMLInputElement>('input[aria-label="子问题 1"]')!,
      '需要什么材料',
    )
    await click(buttonByText(modal(), '保存')!)
    const patch = calls.find((call) => call.init.method === 'PATCH')
    expect(JSON.parse(String(patch?.init.body))).toEqual({
      namespace_id: 'ns1',
      question: '如何申请退款？',
      answer: '在订单页点击退款按钮。',
      sub_questions: [
        { id: 'sq1', question: '旧子问题', deleted: true },
        { question: '需要什么材料' },
      ],
    })
  })

  it('deletes a pair after confirmation', async () => {
    const calls = stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([pair()]),
      },
      {
        method: 'DELETE',
        match: (url) => url === '/v3/qa-pairs/p1',
        status: 204,
      },
    ])
    const container = await render()
    const row = rowByText(container, '如何退款？')
    await click(buttonByText(row, '删除')!)
    const pop = document.body.querySelector('.ant-popconfirm')!
    expect(pop.textContent).toContain('删除问答对？')
    const confirm = Array.from(pop.querySelectorAll('button')).find(
      (button) => button.textContent?.replace(/\s+/g, '') === '删除',
    )
    await click(confirm!)
    expect(
      calls.some((call) => call.init.method === 'DELETE' && call.url === '/v3/qa-pairs/p1'),
    ).toBe(true)
  })

  it('rolls back an enabled toggle failure, reloads the list and shows an inline error', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    let listCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), init })
        if (url === '/v3/namespaces/ns1/plugins') {
          return new Response(JSON.stringify({ items: [plugin('document.qa', true)] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.startsWith('/v3/qa-pairs?')) {
          listCalls += 1
          return new Response(JSON.stringify(listBody([pair({ enabled: true })])), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url === '/v3/qa-pairs/enabled') {
          return new Response(JSON.stringify({ message: '无权限' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    const container = await render()
    const row = rowByText(container, '如何退款？')
    const toggle = row.querySelector<HTMLElement>('[role="switch"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await click(toggle)
    expect(listCalls).toBeGreaterThanOrEqual(2)
    const refreshedRow = rowByText(container, '如何退款？')
    expect(refreshedRow.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe(
      'true',
    )
    expect(refreshedRow.textContent).toContain('切换启用状态失败')
  })

  it('imports a file preview and confirms bulk creation', async () => {
    const calls = stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([pair()]),
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/qa-pairs/import',
        body: {
          items: [
            { question: '导入问题一', answer: '答案一' },
            { question: '导入问题二', answer: '答案二' },
          ],
          total: 2,
        },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/qa-pairs/bulk',
        body: { created: 2 },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '导入')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    expect(modal().textContent).toContain('导入问答对')
    await selectFile(
      modal().querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['q,a'], 'qa.csv', { type: 'text/csv' }),
    )
    const importCall = calls.find((call) => call.url === '/v3/qa-pairs/import')
    const form = importCall?.init.body as FormData
    expect(form.get('namespace_id')).toBe('ns1')
    expect((form.get('file') as File).name).toBe('qa.csv')
    expect(modal().textContent).toContain('预览（2 条）')
    expect(modal().textContent).toContain('导入问题一')
    await click(buttonByText(modal(), '导入 2 条')!)
    const bulk = calls.find((call) => call.url === '/v3/qa-pairs/bulk')
    expect(JSON.parse(String(bulk?.init.body))).toEqual({
      namespace_id: 'ns1',
      items: [
        { question: '导入问题一', answer: '答案一' },
        { question: '导入问题二', answer: '答案二' },
      ],
    })
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
  })

  it('smart imports pairs from text, confirms only ready items and refreshes', async () => {
    const calls = stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([pair()]),
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/qa-pairs/import/preview',
        body: {
          items: [
            { question: '智能问题一', answer: '答案一', status: 'ready' },
            { question: '重复问题', answer: '答案二', status: 'duplicate' },
            {
              question: '',
              answer: '答案三',
              status: 'invalid',
              reason: 'question_required',
            },
            {
              question: '问题很长',
              answer: '答案四',
              status: 'invalid',
              reason: 'question_too_long',
            },
            {
              question: '问题五',
              answer: '',
              status: 'invalid',
              reason: 'answer_required',
            },
            {
              question: '问题六',
              answer: '答案很长',
              status: 'invalid',
              reason: 'answer_too_long',
            },
          ],
          total: 6,
        },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/qa-pairs/bulk',
        body: { created: 1 },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '智能录入')!)
    const modal = () => document.body.querySelector('.ant-modal-content')!
    expect(modal().textContent).toContain('智能录入问答对')
    await setInput(
      modal().querySelector<HTMLTextAreaElement>('textarea')!,
      '智能问题一：答案一',
    )
    await click(buttonByText(modal(), '识别')!)
    const preview = calls.find((call) => call.url === '/v3/qa-pairs/import/preview')
    expect(JSON.parse(String(preview?.init.body))).toEqual({
      namespace_id: 'ns1',
      text: '智能问题一：答案一',
    })
    expect(modal().textContent).toContain('问题')
    expect(modal().textContent).toContain('答案')
    expect(modal().textContent).toContain('问题不能为空')
    expect(modal().textContent).toContain('问题长度不能超过 4000 个字符')
    expect(modal().textContent).toContain('答案不能为空')
    expect(modal().textContent).toContain('答案长度不能超过 200000 个字符')
    const boxes = Array.from(
      modal().querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]'),
    )
    expect(boxes).toHaveLength(6)
    expect(boxes.map((box) => box.checked)).toEqual([true, false, false, false, false, false])
    expect(boxes.map((box) => box.disabled)).toEqual([false, true, true, true, true, true])
    expect(buttonByText(modal(), '导入 1 条')).toBeDefined()
    await click(buttonByText(modal(), '导入 1 条')!)
    const bulk = calls.find((call) => call.url === '/v3/qa-pairs/bulk')
    expect(JSON.parse(String(bulk?.init.body))).toEqual({
      namespace_id: 'ns1',
      items: [{ question: '智能问题一', answer: '答案一' }],
    })
    expect(calls.filter((call) => call.url.startsWith('/v3/qa-pairs?')).length).toBeGreaterThanOrEqual(2)
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    expect(document.body.textContent).toContain('已导入 1 条问答对')
  })

  it('offers smart import from the empty state and opens it', async () => {
    stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([]),
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('还没有问答对')
    expect(buttonByText(container, '新建问答对')).toBeDefined()
    const smart = buttonByText(container, '智能录入')
    expect(smart).toBeDefined()
    await click(smart!)
    const modal = document.body.querySelector('.ant-modal-content')
    expect(modal?.textContent).toContain('智能录入问答对')
    expect(buttonByText(modal!, '识别')).toBeDefined()
  })

  it('keeps list readable but hides all write actions when document.qa is disabled', async () => {
    stubFetch([
      pluginRoute(false),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([pair()]),
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('「问答对」已停用')
    expect(container.textContent).toContain('如何退款？')
    expect(buttonByText(container, '新建问答对')).toBeUndefined()
    expect(buttonByText(container, '导入')).toBeUndefined()
    expect(buttonByText(container, '智能录入')).toBeUndefined()
    const row = rowByText(container, '如何退款？')
    expect(buttonByText(row, '编辑')).toBeUndefined()
    expect(buttonByText(row, '删除')).toBeUndefined()
    expect(row.querySelector('[role="switch"]')).toBeNull()
    expect(row.textContent).toContain('已启用')
  })

  it('closes the smart import modal when document.qa becomes disabled', async () => {
    stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?'),
        body: listBody([pair()]),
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
