import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraphUndo, type GraphUndoApi, type GraphUndoEntry } from '../src/v3/pages/graph/useGraphUndo'
import { GraphDetailPage } from '../src/v3/pages/graph/GraphDetailPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { initTestI18n } from './i18n'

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

beforeAll(async () => {
  await initTestI18n()
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

function entry(label: string) {
  return {
    label,
    undo: vi.fn(async () => {}),
    redo: vi.fn(async () => {}),
  } satisfies GraphUndoEntry
}

function UndoHarness(props: {
  graphId: string
  onError: (error: unknown) => void
  onApplied: () => void
  capture: (api: GraphUndoApi) => void
}) {
  const api = useGraphUndo(props.graphId, { onError: props.onError, onApplied: props.onApplied })
  props.capture(api)
  return null
}

async function renderHarness(graphId = 'g1') {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  const onError = vi.fn()
  const onApplied = vi.fn()
  let api: GraphUndoApi | null = null
  const capture = (next: GraphUndoApi) => {
    api = next
  }
  const element = (id: string) => createElement(UndoHarness, { graphId: id, onError, onApplied, capture })
  await act(async () => {
    root.render(element(graphId))
  })
  return {
    root,
    onError,
    onApplied,
    api: () => api!,
    rerender: async (id: string) => {
      await act(async () => {
        root.render(element(id))
      })
    },
  }
}

describe('useGraphUndo (task 3.2)', () => {
  it('undo/redo invoke the reverse calls and report applied changes', async () => {
    const harness = await renderHarness()
    const item = entry('create')
    await act(() => harness.api().push(item))
    expect(harness.api().canUndo).toBe(true)
    expect(harness.api().canRedo).toBe(false)
    await act(async () => {
      await harness.api().undo()
    })
    expect(item.undo).toHaveBeenCalledTimes(1)
    expect(harness.onApplied).toHaveBeenCalledTimes(1)
    expect(harness.api().canUndo).toBe(false)
    expect(harness.api().canRedo).toBe(true)
    await act(async () => {
      await harness.api().redo()
    })
    expect(item.redo).toHaveBeenCalledTimes(1)
    expect(harness.api().canUndo).toBe(true)
  })

  it('a new push clears the redo stack', async () => {
    const harness = await renderHarness()
    await act(() => harness.api().push(entry('a')))
    await act(async () => {
      await harness.api().undo()
    })
    expect(harness.api().canRedo).toBe(true)
    await act(() => harness.api().push(entry('b')))
    expect(harness.api().canRedo).toBe(false)
    expect(harness.api().redoDepth).toBe(0)
  })

  it('a failed undo keeps the entry and surfaces the error', async () => {
    const harness = await renderHarness()
    const item = entry('broken')
    item.undo.mockRejectedValue(new Error('object_in_use'))
    await act(() => harness.api().push(item))
    await act(async () => {
      await harness.api().undo()
    })
    expect(harness.onError).toHaveBeenCalledTimes(1)
    expect(harness.api().canUndo).toBe(true)
    expect(harness.api().undoDepth).toBe(1)
    expect(harness.api().redoDepth).toBe(0)
    expect(harness.onApplied).not.toHaveBeenCalled()
  })

  it('caps the stack at 50 entries, dropping the oldest', async () => {
    const harness = await renderHarness()
    const entries = Array.from({ length: 51 }, (_, index) => entry(`e${index}`))
    await act(() => {
      for (const item of entries) harness.api().push(item)
    })
    expect(harness.api().undoDepth).toBe(50)
    await act(async () => {
      await harness.api().undo()
    })
    expect(entries[50]!.undo).toHaveBeenCalledTimes(1)
    expect(entries[0]!.undo).not.toHaveBeenCalled()
  })

  it('switching graphs clears both stacks', async () => {
    const harness = await renderHarness('g1')
    await act(() => harness.api().push(entry('a')))
    await act(async () => {
      await harness.api().undo()
    })
    await harness.rerender('g2')
    expect(harness.api().undoDepth).toBe(0)
    expect(harness.api().redoDepth).toBe(0)
  })
})

type RouteStub = { method: string; match: (url: string) => boolean; body?: unknown; status?: number }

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

const node = (id: string, name: string) => ({
  public_id: id,
  tag_id: 10,
  class: 'Person',
  name,
  properties: {},
  visibility: 'space',
  status: 'published',
  confidence: null,
  version: 1,
})

function baseRoutes(nodes: unknown[]): RouteStub[] {
  return [
    {
      method: 'GET',
      match: (url) => url === '/v3/graphs/g1',
      body: {
        public_id: 'g1',
        name: '图谱',
        description: '',
        status: 'active',
        namespace_id: 'ns1',
        ontology: { public_id: 'o1', version: 1 },
        created_at: '2026-12-15T00:00:00.000Z',
        updated_at: '2026-12-15T00:00:00.000Z',
      },
    },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/nodes?'), body: { items: nodes } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/relations'), body: { items: [] } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/tags'), body: { version: 1, items: [{ tag_id: 10, tag_name: 'Person', description: '', properties: [] }] } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/edges'), body: { version: 1, items: [] } },
    { method: 'GET', match: (url) => url === '/v3/graphs/g1/ontology-view', status: 404, body: { code: 'not_found', message: 'unbound' } },
  ]
}

async function renderPage(routes: RouteStub[]) {
  stubMatchMedia()
  const calls = stubFetch(routes)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/ns1/graph/detail?id=g1'] },
        createElement(App, null, createElement(Routes, null, createElement(Route, { path: '*', element: createElement(GraphDetailPage) }))),
      ),
    )
  })
  await flush()
  const svg = container.querySelector('svg')
  if (svg !== null) {
    svg.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 520, right: 640, bottom: 520, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  }
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
  return { container, calls }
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

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal-content')
  expect(element).not.toBeNull()
  return element!
}

async function setInput(root: ParentNode, selector: string, value: string) {
  const input = root.querySelector<HTMLInputElement>(selector)
  expect(input).not.toBeNull()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(() => {
    setter?.call(input, value)
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

function setPlugin() {
  const item: NamespacePluginResponse = {
    key: 'semantic.graph',
    name: 'semantic.graph',
    version: '1.0.0',
    kinds: ['capability'],
    enabled: true,
    default_enabled: true,
    config: {},
    config_schema: { type: 'object', properties: {}, additionalProperties: false },
    resource_types: [],
    ui: { entry: 'graph' },
  }
  useNamespacePluginsStore.setState({
    entries: { ns1: { items: [item], loading: false, loaded: true, error: null, saving: {}, configSaving: {}, rowErrors: {} } },
  })
}

beforeEach(() => {
  localStorage.clear()
  useNamespaceStore.setState({
    namespaces: [{ id: 'ns1', name: '一', description: '', status: 'active', created_at: '2026-12-15T00:00:00.000Z', is_admin: true }],
    currentId: 'ns1',
    loaded: true,
    loading: false,
  })
  setPlugin()
})

describe('GraphDetailPage session undo (task 3.2)', () => {
  it('canvas create pushes an entry; undo hard-deletes and redo recreates', async () => {
    const routes = baseRoutes([])
    routes.push(
      { method: 'POST', match: (url) => url === '/v3/graphs/g1/nodes', body: node('new1', '新节点') },
      { method: 'DELETE', match: (url) => url.startsWith('/v3/entities/new'), status: 204 },
    )
    const { container, calls } = await renderPage(routes)
    expect(buttonByText(container, '撤销')!.disabled).toBe(true)

    await click(buttonByText(container, '手工新建节点')!)
    const selector = modal().querySelector<HTMLElement>('.ant-select-selector')!
    await act(() => {
      selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    await flush()
    const option = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).find(
      (item) => item.textContent?.includes('Person'),
    )
    await click(option!)
    await setInput(modal(), 'input[maxlength="200"]', '新节点')
    await click(buttonByText(modal(), '创建')!)
    expect(calls.some((call) => call.url === '/v3/graphs/g1/nodes' && call.init.method === 'POST')).toBe(true)

    const undoButton = buttonByText(container, '撤销')!
    expect(undoButton.disabled).toBe(false)
    await click(undoButton)
    expect(calls.some((call) => call.url === '/v3/entities/new1' && call.init.method === 'DELETE')).toBe(true)

    const redoButton = buttonByText(container, '重做')!
    expect(redoButton.disabled).toBe(false)
    await click(redoButton)
    const creates = calls.filter((call) => call.url === '/v3/graphs/g1/nodes' && call.init.method === 'POST')
    expect(creates).toHaveLength(2)
    expect(JSON.parse(String(creates[1]?.init.body))).toEqual({ tag_id: 10, name: '新节点' })
  })

  it('governance deprecate never enters the undo stack', async () => {
    const routes = baseRoutes([node('ent1', '甲')])
    routes.push(
      {
        method: 'GET',
        match: (url) => url === '/v3/graphs/g1/nodes/ent1',
        body: { ...node('ent1', '甲'), outgoing: [], incoming: [], evidence: [], facts: [], events: [], aliases: [] },
      },
      { method: 'GET', match: (url) => url === '/v3/entities/ent1/aliases', body: { items: [] } },
      { method: 'POST', match: (url) => url === '/v3/graphs/g1/deprecate', status: 204 },
    )
    const { container, calls } = await renderPage(routes)
    const svg = container.querySelector('svg')!
    const nodeGroup = svg.querySelector('g[cursor="pointer"]')!
    await act(() => {
      nodeGroup.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 320, clientY: 90, button: 0 }))
    })
    await flush()
    await click(buttonByText(container, '移除节点')!)
    const confirm = document.body.querySelector<HTMLElement>('.ant-modal-confirm')!
    await click(buttonByText(confirm, '移除')!)
    expect(calls.some((call) => call.url === '/v3/graphs/g1/deprecate' && call.init.method === 'POST')).toBe(true)
    expect(buttonByText(container, '撤销')!.disabled).toBe(true)
  })
})
