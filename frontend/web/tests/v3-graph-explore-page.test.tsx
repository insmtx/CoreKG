import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  findPaths: vi.fn(),
  fetchSubgraph: vi.fn(),
}))
vi.mock('../src/api/v3/domains/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/v3/domains/graph')>()
  return { ...actual, findPaths: api.findPaths, fetchSubgraph: api.fetchSubgraph }
})

import { GraphDetailPage } from '../src/v3/pages/graph/GraphDetailPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { initTestI18n } from './i18n'

type RouteStub = { method: string; match: (url: string) => boolean; body?: unknown; status?: number }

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

const entity = (id: string, name: string) => ({
  public_id: id,
  class: 'Person',
  name,
  properties: {},
  visibility: 'space' as const,
  status: 'published' as const,
  confidence: null,
  merged_into: null,
  version: 1,
})

const relation = (id: string, subject: string, object: string) => ({
  public_id: id,
  type_id: 7,
  type: 'KNOWS',
  subject,
  object,
  properties: {},
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: null,
  visibility: 'space' as const,
  status: 'published' as const,
  version: 1,
})

function graphRoutes(): RouteStub[] {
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
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/nodes?'), body: { items: [node('ent1', '甲'), node('ent2', '乙')] } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/relations'), body: { items: [relation('rel1', 'ent1', 'ent2')] } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/tags'), body: { version: 1, items: [{ tag_id: 10, tag_name: 'Person', description: '', properties: [] }] } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/edges'), body: { version: 1, items: [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }] } },
    { method: 'GET', match: (url) => url === '/v3/graphs/g1/ontology-view', status: 404, body: { code: 'not_found', message: 'unbound' } },
  ]
}

function stubFetch(routes: RouteStub[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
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

async function renderPage() {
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
  stubFetch(graphRoutes())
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
  return container
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

async function fire(element: Element, event: Event) {
  await act(() => {
    element.dispatchEvent(event)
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

async function selectBothNodes(container: HTMLElement) {
  const svg = container.querySelector('svg')!
  const background = svg.querySelector('rect')!
  await fire(background, new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, button: 0 }))
  await fire(svg, new MouseEvent('pointermove', { bubbles: true, clientX: 630, clientY: 510 }))
  await fire(svg, new MouseEvent('pointerup', { bubbles: true, clientX: 630, clientY: 510 }))
}

const halos = (container: HTMLElement) =>
  container.querySelectorAll('svg circle[fill="var(--color-warning)"]')
const activeLines = (container: HTMLElement) =>
  container.querySelectorAll('svg line[stroke="var(--color-primary)"]')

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

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  useNamespaceStore.setState({
    namespaces: [{ id: 'ns1', name: '一', description: '', status: 'active', created_at: '2026-12-15T00:00:00.000Z', is_admin: true }],
    currentId: 'ns1',
    loaded: true,
    loading: false,
  })
  setPlugin()
  api.findPaths.mockResolvedValue({ paths: [], truncated: false })
  api.fetchSubgraph.mockResolvedValue({ nodes: [], edges: [], truncated: false })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('GraphDetailPage explore merge + highlight (task 3.2 fix M1/M2)', () => {
  it('path results merge into the canvas, highlight persistently, and clear on close', async () => {
    api.findPaths.mockResolvedValue({
      paths: [
        {
          nodes: [entity('ent1', '甲'), entity('ent2', '乙'), entity('ent3', '丙')],
          edges: [relation('rel1', 'ent1', 'ent2'), relation('rel2', 'ent2', 'ent3')],
          length: 2,
        },
      ],
      truncated: false,
    })
    const container = await renderPage()
    await selectBothNodes(container)
    await click(buttonByText(container, '路径分析')!)
    await click(buttonByText(modal(), '查询路径')!)
    expect(api.findPaths).toHaveBeenCalledWith('g1', {
      from: 'ent1',
      to: 'ent2',
      max_depth: 3,
      limit: 5,
      direction: 'both',
    })
    // ent3 + rel2 merged into the canvas.
    expect(container.querySelectorAll('svg g[cursor="pointer"]')).toHaveLength(3)
    expect(container.textContent).toContain('丙')
    expect(halos(container)).toHaveLength(3)
    expect(activeLines(container)).toHaveLength(2)

    // Highlights persist past the legacy 2s fade window (M1).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2100))
    })
    expect(halos(container)).toHaveLength(3)
    expect(activeLines(container)).toHaveLength(2)

    await click(document.body.querySelector('.ant-modal-close')!)
    expect(halos(container)).toHaveLength(0)
    expect(activeLines(container)).toHaveLength(0)
  })

  it('subgraph results merge into the canvas and clear highlights on close', async () => {
    api.fetchSubgraph.mockResolvedValue({
      nodes: [entity('ent1', '甲'), entity('ent2', '乙'), entity('ent3', '丙')],
      edges: [relation('rel2', 'ent2', 'ent3')],
      truncated: false,
    })
    const container = await renderPage()
    await selectBothNodes(container)
    await click(buttonByText(container, '子图探索')!)
    await click(buttonByText(modal(), '查询子图')!)
    expect(api.fetchSubgraph).toHaveBeenCalledWith('g1', {
      start_ids: ['ent1', 'ent2'],
      depth: 1,
      direction: 'both',
      limit: 200,
    })
    expect(container.querySelectorAll('svg g[cursor="pointer"]')).toHaveLength(3)
    expect(halos(container)).toHaveLength(3)
    expect(activeLines(container)).toHaveLength(1)

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2100))
    })
    expect(halos(container)).toHaveLength(3)

    await click(document.body.querySelector('.ant-modal-close')!)
    expect(halos(container)).toHaveLength(0)
    expect(activeLines(container)).toHaveLength(0)
  })
})
