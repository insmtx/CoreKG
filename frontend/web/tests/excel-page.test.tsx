import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExcelPage } from '../src/v3/pages/namespace/ExcelPage'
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

const columns = [
  { source_name: '月份', name: 'c1', type: 'text' },
  { source_name: '', name: 'c2', type: 'number' },
]

const sheets = {
  items: [
    {
      id: 'sheet1',
      document_id: 'doc1',
      document_title: '销售.xlsx',
      sheet_index: 0,
      name: 'Sheet1',
      header_row: 1,
      total_rows: 120,
      total_columns: 2,
      columns,
    },
    {
      id: 'sheet2',
      document_id: 'doc2',
      document_title: '预算.xlsx',
      sheet_index: 0,
      name: '明细',
      header_row: 1,
      total_rows: 3,
      total_columns: 2,
      columns,
    },
  ],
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

async function render(path = '/namespaces/ns1/excel') {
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
                path: '/namespaces/:id/excel',
                element: createElement(ExcelPage),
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

const pluginRoute = (enabled = true): RouteStub => ({
  method: 'GET',
  match: (url) => url === '/v3/namespaces/ns1/plugins',
  body: { items: [plugin('document.excel', enabled)] },
})

const sheetsRoute: RouteStub = {
  method: 'GET',
  match: (url) => url === '/v3/excel/sheets?namespace_id=ns1',
  body: sheets,
}

const rowsRoute: RouteStub = {
  method: 'GET',
  match: (url) => url.startsWith('/v3/excel/sheets/sheet1/rows'),
  body: {
    columns,
    rows: [
      ['1月', '100'],
      ['2月', '200'],
    ],
    offset: 0,
    limit: 50,
    total: 120,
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

describe('ExcelPage', () => {
  it('groups sheets by document, renders rows with header fallback and paginates', async () => {
    const calls = stubFetch([
      pluginRoute(),
      sheetsRoute,
      {
        method: 'GET',
        match: (url) => url === '/v3/excel/sheets/sheet1/rows?offset=0&limit=50',
        body: {
          columns,
          rows: [
            ['1月', '100'],
            ['2月', '200'],
          ],
          offset: 0,
          limit: 50,
          total: 120,
        },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/excel/sheets/sheet1/rows?offset=50&limit=50',
        body: {
          columns,
          rows: [['51月', '5100']],
          offset: 50,
          limit: 50,
          total: 120,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/excel/sheets/sheet2/rows'),
        body: {
          columns,
          rows: [['预算', '999']],
          offset: 0,
          limit: 50,
          total: 1,
        },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('销售.xlsx')
    expect(container.textContent).toContain('预算.xlsx')
    expect(container.textContent).toContain('Sheet1')
    expect(container.textContent).toContain('共 120 行')
    const headers = Array.from(container.querySelectorAll('th')).map((th) => th.textContent)
    expect(headers).toContain('月份')
    expect(headers).toContain('c2')
    expect(container.textContent).toContain('1月')
    expect(container.textContent).toContain('100')

    const pageTwo = container.querySelector<HTMLElement>('.ant-pagination-item-2')!
    await click(pageTwo)
    expect(
      calls.some((call) => call.url === '/v3/excel/sheets/sheet1/rows?offset=50&limit=50'),
    ).toBe(true)
    expect(container.textContent).toContain('51月')

    await click(buttonByText(container, '明细')!)
    expect(container.textContent).toContain('预算')
    expect(container.textContent).toContain('999')
    expect(
      calls.some((call) => call.url === '/v3/excel/sheets/sheet2/rows?offset=0&limit=50'),
    ).toBe(true)
  })

  it('deep-links to the source sheet and highlights the target row', async () => {
    const calls = stubFetch([
      pluginRoute(),
      sheetsRoute,
      {
        method: 'GET',
        match: (url) => url === '/v3/excel/sheets/sheet2/rows?offset=0&limit=50',
        body: {
          columns,
          rows: [
            ['预算', '999'],
            ['执行', '888'],
            ['目标行', '777'],
          ],
          offset: 0,
          limit: 50,
          total: 3,
        },
      },
    ])
    const container = await render(
      '/namespaces/ns1/excel?document=doc2&sheet=sheet2&row=3',
    )
    expect(calls.some((call) => call.url === '/v3/excel/sheets/sheet2/rows?offset=0&limit=50')).toBe(
      true,
    )
    expect(container.querySelector('[data-highlighted-row="3"]')).not.toBeNull()
    const row = Array.from(container.querySelectorAll('tr')).find((item) =>
      item.textContent?.includes('目标行'),
    )
    expect(row).toBeDefined()
    expect(row?.getAttribute('style')).toContain('background')
  })

  it('asks the selected sheet and renders answer, sql, result rows and referenced sheets', async () => {
    const calls = stubFetch([
      pluginRoute(),
      sheetsRoute,
      rowsRoute,
      {
        method: 'POST',
        match: (url) => url === '/v3/excel/ask',
        body: {
          answer: '1月销售额为 100',
          sql: 'select "c2" from sheet1 where "c1" = \'1月\'',
          columns: ['月份', '销售额'],
          rows: [['1月', '100']],
          sheets: [{ id: 'sheet1', name: 'Sheet1' }],
        },
      },
    ])
    const container = await render()
    const input = container.querySelector<HTMLInputElement>(
      'textarea[aria-label="针对当前表格提问"]',
    )
    expect(input).not.toBeNull()
    await setInput(input!, '1月销售额是多少')
    await click(buttonByText(container, '提问')!)
    const post = calls.find((call) => call.init.method === 'POST')
    expect(JSON.parse(String(post?.init.body))).toEqual({
      namespace_id: 'ns1',
      sheet_ids: ['sheet1'],
      question: '1月销售额是多少',
    })
    expect(container.textContent).toContain('1月销售额为 100')
    expect(container.textContent).toContain('select "c2" from sheet1')
    expect(container.textContent).toContain('引用表格：Sheet1')
    expect(container.textContent).toContain('销售额')
  })

  it('shows ask error alert and allows retry', async () => {
    let attempts = 0
    stubFetch([
      pluginRoute(),
      sheetsRoute,
      rowsRoute,
      {
        method: 'POST',
        match: (url) => url === '/v3/excel/ask',
        body: { message: '模型不可用' },
        status: 500,
      },
    ])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url === '/v3/namespaces/ns1/plugins') {
          return new Response(JSON.stringify({ items: [plugin('document.excel', true)] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url === '/v3/excel/sheets?namespace_id=ns1') {
          return new Response(JSON.stringify(sheets), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.startsWith('/v3/excel/sheets/sheet1/rows')) {
          return new Response(
            JSON.stringify({
              columns,
              rows: [['1月', '100']],
              offset: 0,
              limit: 50,
              total: 1,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url === '/v3/excel/ask') {
          attempts += 1
          if (attempts === 1) {
            return new Response(JSON.stringify({ message: '模型不可用' }), {
              status: 500,
              headers: { 'content-type': 'application/json' },
            })
          }
          return new Response(
            JSON.stringify({
              answer: '重试成功',
              sql: 'select 1',
              columns: ['v'],
              rows: [['1']],
              sheets: [{ id: 'sheet1', name: 'Sheet1' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    const container = await render()
    await setInput(
      container.querySelector<HTMLTextAreaElement>('textarea[aria-label="针对当前表格提问"]')!,
      '有问题',
    )
    await click(buttonByText(container, '提问')!)
    expect(container.textContent).toContain('问答失败')
    await click(buttonByText(container, '重试')!)
    expect(container.textContent).toContain('重试成功')
    expect(attempts).toBe(2)
  })

  it('keeps sheets readable when document.excel is disabled and hides the ask form', async () => {
    stubFetch([pluginRoute(false), sheetsRoute, rowsRoute])
    const container = await render()
    expect(container.textContent).toContain('「Excel 表格」已停用')
    expect(container.textContent).toContain('1月')
    expect(
      container.querySelector('textarea[aria-label="针对当前表格提问"]'),
    ).toBeNull()
    expect(buttonByText(container, '提问')).toBeUndefined()
  })

  it('shows an empty state linking to documents when there are no sheets', async () => {
    stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url === '/v3/excel/sheets?namespace_id=ns1',
        body: { items: [] },
      },
    ])
    const container = await render()
    expect(container.textContent).toContain('还没有可浏览的 Excel 表格')
    const link = Array.from(container.querySelectorAll('a')).find((a) =>
      a.textContent?.includes('前往文档'),
    )
    expect(link?.getAttribute('href')).toBe('/namespaces/ns1/docs')
  })
})
