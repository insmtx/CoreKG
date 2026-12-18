import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphImportSmartModal } from '../src/v3/pages/graph/GraphImportSmartModal'
import { GraphDetailPage } from '../src/v3/pages/graph/GraphDetailPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { initTestI18n } from './i18n'
import * as graphApi from '../src/api/v3/domains/graph'

vi.mock('../src/api/v3/domains/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/v3/domains/graph')>()
  return {
    ...actual,
    previewGraphImport: vi.fn(),
    previewGraphImportFile: vi.fn(),
    bulkImportGraph: vi.fn(),
  }
})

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

function graph() {
  return {
    public_id: 'g1',
    name: '供应链图谱',
    description: '',
    status: 'active',
    namespace_id: 'ns1',
    ontology: { public_id: 'o1', version: 1 },
    created_at: '2026-12-15T00:00:00.000Z',
    updated_at: '2026-12-15T00:00:00.000Z',
  }
}

function setGraphPlugin(enabled: boolean) {
  const item: NamespacePluginResponse = {
    key: 'semantic.graph',
    name: 'semantic.graph',
    version: '1.0.0',
    kinds: ['capability'],
    enabled,
    default_enabled: true,
    config: {},
    config_schema: { type: 'object', properties: {}, additionalProperties: false },
    resource_types: [],
    ui: { entry: 'graph' },
  }
  useNamespacePluginsStore.setState({
    entries: {
      ns1: {
        items: [item],
        loading: false,
        loaded: true,
        error: null,
        saving: {},
        configSaving: {},
        rowErrors: {},
      },
    },
  })
}

const roots: Array<ReturnType<typeof createRoot>> = []

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function flush() {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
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

async function render(element: ReturnType<typeof createElement>, path = '/') {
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
          App,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, { path: '*', element }),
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

function buttonsByText(root: ParentNode, text: string): HTMLButtonElement[] {
  const target = text.replace(/\s+/g, '')
  return Array.from(root.querySelectorAll('button')).filter(
    (button) => button.textContent?.replace(/\s+/g, '') === target,
  )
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
  await flush()
}

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal-content')
  expect(element).not.toBeNull()
  return element!
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  vi.mocked(graphApi.previewGraphImport).mockReset()
  vi.mocked(graphApi.previewGraphImportFile).mockReset()
  vi.mocked(graphApi.bulkImportGraph).mockReset()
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
  useNamespacePluginsStore.setState({ entries: {} })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('GraphImportSmartModal', () => {
  it('renders preview columns, submits only ready items and passes node_ids to onImported', async () => {
    const preview = vi.mocked(graphApi.previewGraphImport).mockResolvedValue({
      items: [
        {
          subject: '张三',
          subject_class: 'Person',
          relation: 'WORKS_AT',
          object: '某公司',
          object_class: 'Organization',
          status: 'ready',
        },
        {
          subject: '李四',
          subject_class: 'Person',
          relation: 'WORKS_AT',
          object: '某公司',
          object_class: 'Org',
          status: 'invalid',
          reason: 'graph_class_not_found',
        },
        {
          subject: '张三',
          subject_class: 'Person',
          relation: 'WORKS_AT',
          object: '某公司',
          object_class: 'Organization',
          status: 'duplicate',
          reason: 'graph_relation_exists',
        },
      ],
      total: 3,
    })
    const bulk = vi.mocked(graphApi.bulkImportGraph).mockResolvedValue({
      created: 1,
      node_ids: ['n1', 'n2'],
    })
    const onImported = vi.fn(async () => {})
    const onClose = vi.fn()
    await render(
      createElement(GraphImportSmartModal, {
        graphId: 'g1',
        onClose,
        onImported,
      }),
    )

    expect(modal().textContent).toContain('智能录入知识图谱')
    await setTextArea(modal(), '张三：人物 -[任职于]-> 某公司：组织')
    await click(buttonByText(modal(), '识别')!)

    expect(preview).toHaveBeenCalledWith('g1', '张三：人物 -[任职于]-> 某公司：组织')
    expect(modal().textContent).toContain('主体')
    expect(modal().textContent).toContain('主体类型')
    expect(modal().textContent).toContain('关系')
    expect(modal().textContent).toContain('客体')
    expect(modal().textContent).toContain('客体类型')
    expect(modal().textContent).toContain('类型不存在')
    expect(modal().textContent).toContain('关系已存在')

    const boxes = Array.from(
      modal().querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]'),
    )
    expect(boxes.map((box) => box.checked)).toEqual([true, false, false])
    expect(boxes.map((box) => box.disabled)).toEqual([false, true, true])
    expect(buttonByText(modal(), '导入 1 条')).toBeDefined()

    await click(buttonByText(modal(), '导入 1 条')!)
    expect(bulk).toHaveBeenCalledWith('g1', [
      {
        subject: '张三',
        subject_class: 'Person',
        relation: 'WORKS_AT',
        object: '某公司',
        object_class: 'Organization',
      },
    ])
    expect(onImported).toHaveBeenCalledWith(['n1', 'n2'])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('extracts uploaded files through previewGraphImportFile', async () => {
    const previewFile = vi.mocked(graphApi.previewGraphImportFile).mockResolvedValue({
      items: [
        {
          subject: '甲',
          subject_class: 'Person',
          relation: 'KNOWS',
          object: '乙',
          object_class: 'Person',
          status: 'ready',
        },
      ],
      total: 1,
    })
    await render(
      createElement(GraphImportSmartModal, {
        graphId: 'g1',
        onClose: vi.fn(),
        onImported: vi.fn(),
      }),
    )
    const input = modal().querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).not.toBeNull()
    const file = new File(['subject,subject_class,relation,object,object_class'], 'graph.csv', {
      type: 'text/csv',
    })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(() => {
      input!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    expect(previewFile).toHaveBeenCalledTimes(1)
    expect(previewFile.mock.calls[0]?.[0]).toBe('g1')
    expect(previewFile.mock.calls[0]?.[1].name).toBe('graph.csv')
  })
})

describe('GraphDetailPage smart import entry', () => {
  const graphRoutes: RouteStub[] = [
    { method: 'GET', match: (url) => url === '/v3/graphs/g1', body: graph() },
    {
      method: 'GET',
      match: (url) => url.startsWith('/v3/graphs/g1/nodes'),
      body: { items: [] },
    },
    {
      method: 'GET',
      match: (url) => url.startsWith('/v3/graphs/g1/relations'),
      body: { items: [] },
    },
    {
      method: 'GET',
      match: (url) => url.startsWith('/v3/graphs/g1/tags'),
      body: { version: 1, items: [] },
    },
    {
      method: 'GET',
      match: (url) => url.startsWith('/v3/graphs/g1/edges'),
      body: { version: 1, items: [] },
    },
  ]

  it('shows smart import entries on the header and empty canvas when enabled', async () => {
    setGraphPlugin(true)
    stubFetch(graphRoutes)
    const container = await render(
      createElement(GraphDetailPage),
      '/ns1/graph/detail?id=g1',
    )

    expect(buttonByText(container, '快速添加')).toBeDefined()
    expect(buttonByText(container, '批量录入')).toBeDefined()
    const entries = buttonsByText(container, '智能录入')
    expect(entries).toHaveLength(2)

    await click(entries[0]!)
    expect(modal().textContent).toContain('智能录入知识图谱')
    expect(buttonByText(modal(), '识别')).toBeDefined()
  })

  it('hides smart import entries when semantic.graph is disabled', async () => {
    setGraphPlugin(false)
    stubFetch(graphRoutes)
    const container = await render(
      createElement(GraphDetailPage),
      '/ns1/graph/detail?id=g1',
    )

    expect(buttonsByText(container, '智能录入')).toHaveLength(0)
  })
})
