import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  previewBulk: vi.fn(),
  runBulk: vi.fn(),
  exportGraph: vi.fn(),
}))
vi.mock('../src/api/v3/domains/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/v3/domains/graph')>()
  return { ...actual, previewBulk: api.previewBulk, runBulk: api.runBulk, exportGraph: api.exportGraph }
})

import { GraphDetailPage } from '../src/v3/pages/graph/GraphDetailPage'
import { HttpError } from '../src/api/v3/client'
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

const relation = {
  public_id: 'rel1',
  type_id: 7,
  type: 'KNOWS',
  subject: 'ent1',
  object: 'ent2',
  properties: {},
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: null,
  visibility: 'space',
  status: 'published',
  version: 1,
}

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
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/relations'), body: { items: [relation] } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/tags'), body: { version: 1, items: [{ tag_id: 10, tag_name: 'Person', description: '', properties: [] }] } },
    { method: 'GET', match: (url) => url.startsWith('/v3/graphs/g1/edges'), body: { version: 1, items: [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }] } },
    { method: 'GET', match: (url) => url === '/v3/graphs/g1/ontology-view', status: 404, body: { code: 'not_found', message: 'unbound' } },
  ]
}

const eovClass = (key: string, name: string) => ({
  key,
  name,
  description: '',
  parent_key: null,
  deprecated: false,
  inherited: false,
  source: { layer: 'customer', version: 1, ontology_public_id: 'o1', family_public_id: null },
  properties: [],
})

const eovViewRoute: RouteStub = {
  method: 'GET',
  match: (url) => url === '/v3/graphs/g1/ontology-view',
  body: {
    current: {
      eov_public_id: 'eov1',
      content_hash: 'hash',
      schema_version: 1,
      created_at: '2026-12-01T00:00:00.000Z',
      members: [],
      classes: [eovClass('person', 'Person'), eovClass('organization', 'Organization')],
      relations: [],
      rules: [],
    },
    history: [],
  },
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

async function renderPage(routes: RouteStub[]) {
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

/** Marquee over the whole canvas selects both nodes without opening the inspector. */
async function selectBothNodes(container: HTMLElement) {
  const svg = container.querySelector('svg')!
  const background = svg.querySelector('rect')!
  await fire(background, new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, button: 0 }))
  await fire(svg, new MouseEvent('pointermove', { bubbles: true, clientX: 630, clientY: 510 }))
  await fire(svg, new MouseEvent('pointerup', { bubbles: true, clientX: 630, clientY: 510 }))
}

async function chooseSelect(container: HTMLElement, index: number, optionText: string) {
  const selector = container.querySelectorAll<HTMLElement>('.ant-select-selector')[index]
  expect(selector).toBeDefined()
  await act(() => {
    selector!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  await flush()
  const option = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).find(
    (item) => item.textContent?.includes(optionText),
  )
  expect(option).toBeDefined()
  await click(option!)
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

function setPlugin(enabled: boolean) {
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
  setPlugin(true)
  api.previewBulk.mockResolvedValue({ op: 'deprecate', target_type: 'entity', items: [] })
  api.runBulk.mockResolvedValue({ succeeded: [], failed: [] })
  api.exportGraph.mockResolvedValue(new Blob(['{}']))
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('GraphDetailPage export (task 3.2)', () => {
  it('downloads JSON and CSV with graph-<id> filenames and revokes the URL', async () => {
    const createObjectURL = vi.fn(() => 'blob:graph')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const downloads: string[] = []
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download)
    })
    const { container } = await renderPage(graphRoutes())

    await click(buttonByText(container, '导出 JSON')!)
    expect(api.exportGraph).toHaveBeenCalledWith('g1', 'json')
    expect(downloads).toEqual(['graph-g1.json'])
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:graph')

    await click(buttonByText(container, '导出 CSV')!)
    expect(api.exportGraph).toHaveBeenCalledWith('g1', 'csv')
    expect(downloads).toEqual(['graph-g1.json', 'graph-g1.csv'])
    anchorClick.mockRestore()
  })
})

describe('GraphDetailPage bulk (task 3.2)', () => {
  const blockedPreview = {
    op: 'deprecate',
    target_type: 'entity',
    items: [
      { public_id: 'ent1', executable: true, code: null, message: null, affected: [] },
      {
        public_id: 'ent2',
        executable: false,
        code: 'object_in_use',
        message: '关系引用该节点',
        affected: [{ target_type: 'relation', public_id: 'rel1', reasons: ['引用该节点'] }],
      },
    ],
  }

  it('previews the selection, blocks all-or-nothing confirm and lists affected objects', async () => {
    api.previewBulk.mockResolvedValue(blockedPreview)
    const { container } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    expect(container.textContent).toContain('已选 2 项')
    await click(buttonByText(container, '预览')!)
    expect(api.previewBulk).toHaveBeenCalledWith('g1', {
      op: 'deprecate',
      target_type: 'entity',
      ids: ['ent1', 'ent2'],
    })
    expect(modal().textContent).toContain('批量操作预览')
    expect(modal().textContent).toContain('object_in_use')
    expect(modal().textContent).toContain('关系引用该节点')
    expect(modal().textContent).toContain('rel1')
    expect(modal().textContent).toContain('引用该节点')
    expect(modal().textContent).toContain('整批将被拒绝')
    expect(buttonByText(modal(), '确认执行')!.disabled).toBe(true)
    expect(api.runBulk).not.toHaveBeenCalled()
  })

  it('partial mode executes, shows succeeded/failed and refreshes with cleared selection', async () => {
    api.previewBulk.mockResolvedValue(blockedPreview)
    api.runBulk.mockResolvedValue({
      succeeded: ['ent1'],
      failed: [{ public_id: 'ent2', code: 'object_in_use', message: '关系引用该节点', affected: [] }],
    })
    const { container, calls } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    const partial = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await click(partial)
    await click(buttonByText(container, '预览')!)
    expect(api.previewBulk).toHaveBeenLastCalledWith('g1', {
      op: 'deprecate',
      target_type: 'entity',
      ids: ['ent1', 'ent2'],
      mode: 'partial',
    })
    const confirm = buttonByText(modal(), '确认执行')!
    expect(confirm.disabled).toBe(false)
    const listCallsBefore = calls.filter((call) => call.url.startsWith('/v3/graphs/g1/nodes?')).length
    await click(confirm)
    expect(api.runBulk).toHaveBeenCalledWith('g1', {
      op: 'deprecate',
      target_type: 'entity',
      ids: ['ent1', 'ent2'],
      mode: 'partial',
    })
    expect(modal().textContent).toContain('成功 1 项')
    expect(modal().textContent).toContain('失败 1 项')
    const listCallsAfter = calls.filter((call) => call.url.startsWith('/v3/graphs/g1/nodes?')).length
    expect(listCallsAfter).toBeGreaterThan(listCallsBefore)
    expect(container.textContent).not.toContain('已选 2 项')
  })

  it('409 bulk_blocked shows the failed details without refreshing', async () => {
    api.previewBulk.mockResolvedValue({
      op: 'deprecate',
      target_type: 'entity',
      items: [{ public_id: 'ent1', executable: true, code: null, message: null, affected: [] }],
    })
    api.runBulk.mockRejectedValue(
      new HttpError(409, 'bulk_blocked', '整批被拒绝', {
        failed: [{ public_id: 'ent2', code: 'object_in_use', message: '关系引用该节点', affected: [] }],
      }),
    )
    const { container, calls } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    await click(buttonByText(container, '预览')!)
    const listCallsBefore = calls.filter((call) => call.url.startsWith('/v3/graphs/g1/nodes?')).length
    await click(buttonByText(modal(), '确认执行')!)
    expect(modal().textContent).toContain('整批被拒绝，未执行任何变更')
    expect(modal().textContent).toContain('object_in_use')
    const listCallsAfter = calls.filter((call) => call.url.startsWith('/v3/graphs/g1/nodes?')).length
    expect(listCallsAfter).toBe(listCallsBefore)
  })

  it('mixed node/edge selection disables execution with a hint', async () => {
    const { container } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    const hit = container.querySelector('svg line[stroke="transparent"]')!
    await fire(hit, new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    expect(container.textContent).toContain('已选 3 项')
    expect(container.textContent).toContain('批量操作只能选择同一类型')
    expect(buttonByText(container, '预览')!.disabled).toBe(true)
    expect(api.previewBulk).not.toHaveBeenCalled()
  })

  it('update_visibility sends the visibility patch for the derived target', async () => {
    const { container } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    await chooseSelect(container, 0, '修改可见性')
    await click(buttonByText(container, '预览')!)
    expect(api.previewBulk).toHaveBeenLastCalledWith('g1', {
      op: 'update_visibility',
      target_type: 'entity',
      ids: ['ent1', 'ent2'],
      patch: { visibility: 'restricted' },
    })
  })

  it('update_visibility with a blocked item stays executable without mode (I1)', async () => {
    api.previewBulk.mockResolvedValue({
      op: 'update_visibility',
      target_type: 'entity',
      items: [
        { public_id: 'ent1', executable: true, code: null, message: null, affected: [] },
        {
          public_id: 'ent2',
          executable: false,
          code: 'class_change_blocked',
          message: '类型不兼容',
          affected: [],
        },
      ],
    })
    api.runBulk.mockResolvedValue({
      succeeded: ['ent1'],
      failed: [{ public_id: 'ent2', code: 'class_change_blocked', message: '类型不兼容', affected: [] }],
    })
    const { container } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    await chooseSelect(container, 0, '修改可见性')
    await click(buttonByText(container, '预览')!)
    expect(modal().textContent).not.toContain('整批将被拒绝')
    const confirm = buttonByText(modal(), '确认执行')!
    expect(confirm.disabled).toBe(false)
    await click(confirm)
    expect(api.runBulk).toHaveBeenCalledWith('g1', {
      op: 'update_visibility',
      target_type: 'entity',
      ids: ['ent1', 'ent2'],
      patch: { visibility: 'restricted' },
    })
    expect(modal().textContent).toContain('成功 1 项')
    expect(modal().textContent).toContain('失败 1 项')
  })

  it('update_class offers EOV classes and sends the chosen class (M5)', async () => {
    const { container } = await renderPage([eovViewRoute, ...graphRoutes()])
    await selectBothNodes(container)
    await chooseSelect(container, 0, '修改类型')
    await chooseSelect(container, 1, 'Organization')
    await click(buttonByText(container, '预览')!)
    expect(api.previewBulk).toHaveBeenLastCalledWith('g1', {
      op: 'update_class',
      target_type: 'entity',
      ids: ['ent1', 'ent2'],
      patch: { class: 'Organization' },
    })
  })

  it('update_class falls back to free text when no EOV is bound (M5)', async () => {
    const { container } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    await chooseSelect(container, 0, '修改类型')
    await setInput(container, 'input[placeholder="选择类型"]', 'NewClass')
    await click(buttonByText(container, '预览')!)
    expect(api.previewBulk).toHaveBeenLastCalledWith('g1', {
      op: 'update_class',
      target_type: 'entity',
      ids: ['ent1', 'ent2'],
      patch: { class: 'NewClass' },
    })
  })

  it('edge-only selection hides update_class and clearing selection resets the op (M5)', async () => {
    const { container } = await renderPage(graphRoutes())
    await selectBothNodes(container)
    await chooseSelect(container, 0, '修改类型')
    // Toggle both nodes off; the toolbar disappears and state resets.
    for (const group of Array.from(container.querySelectorAll('svg g[cursor="pointer"]'))) {
      await act(() => {
        group.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, ctrlKey: true, button: 0 }))
      })
      await flush()
    }
    expect(container.textContent).not.toContain('已选')
    await selectBothNodes(container)
    expect(container.querySelector('.ant-select-selector')!.textContent).toContain('废弃')

    // Edge-only selection must not offer the entity-only update_class op.
    const hit = container.querySelector('svg line[stroke="transparent"]')!
    await fire(hit, new MouseEvent('click', { bubbles: true }))
    const selector = container.querySelectorAll<HTMLElement>('.ant-select-selector')[0]!
    await act(() => {
      selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    await flush()
    const options = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).map(
      (item) => item.textContent,
    )
    expect(options).toContain('修改可见性')
    expect(options).not.toContain('修改类型')
  })
})
