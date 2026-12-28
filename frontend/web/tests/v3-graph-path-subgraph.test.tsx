import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphPathsResponse, GraphSubgraphResponse } from '@corekg/contracts'

const api = vi.hoisted(() => ({
  findPaths: vi.fn(),
  fetchSubgraph: vi.fn(),
}))
vi.mock('../src/api/v3/domains/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/v3/domains/graph')>()
  return { ...actual, findPaths: api.findPaths, fetchSubgraph: api.fetchSubgraph }
})

import { PathAnalysisModal } from '../src/v3/pages/graph/PathAnalysisModal'
import { SubgraphModal } from '../src/v3/pages/graph/SubgraphModal'
import { HttpError } from '../src/api/v3/client'
import type { GraphNode } from '../src/api/v3/domains/graph'
import { initTestI18n } from './i18n'

const nodes: GraphNode[] = ['ent1', 'ent2', 'ent3'].map((id, index) => ({
  public_id: id,
  tag_id: 10,
  class: 'Person',
  name: `节点${index + 1}`,
  properties: {},
  visibility: 'space',
  status: 'published',
  confidence: null,
  version: 1,
}))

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

const relation = {
  public_id: 'rel1',
  type_id: 7,
  type: 'KNOWS',
  subject: 'ent1',
  object: 'ent2',
  properties: {},
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: null,
  visibility: 'space' as const,
  status: 'published' as const,
  version: 1,
}

const edges = [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }]
const tags = [{ tag_id: 10, tag_name: 'Person', description: '', properties: [] }]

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

async function render(element: ReturnType<typeof createElement>) {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(createElement(App, null, element))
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

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal-content')
  expect(element).not.toBeNull()
  return element!
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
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

describe('PathAnalysisModal', () => {
  const renderPaths = (overrides: Record<string, unknown> = {}) =>
    render(
      createElement(PathAnalysisModal, {
        graphId: 'g1',
        nodes,
        edges,
        open: true,
        onClose: vi.fn(),
        onPaths: vi.fn(),
        onPathFocus: vi.fn(),
        ...overrides,
      }),
    )

  it('requires from/to before calling the API', async () => {
    await renderPaths()
    await click(buttonByText(modal(), '查询路径')!)
    expect(api.findPaths).not.toHaveBeenCalled()
    expect(modal().textContent).toContain('请选择起点和终点')
  })

  it('prefills from/to and submits with contract defaults', async () => {
    await renderPaths({ initialFrom: 'ent1', initialTo: 'ent2' })
    await click(buttonByText(modal(), '查询路径')!)
    expect(api.findPaths).toHaveBeenCalledWith('g1', {
      from: 'ent1',
      to: 'ent2',
      max_depth: 3,
      limit: 5,
      direction: 'both',
    })
  })

  it('renders paths, reports the response and focuses one path on click', async () => {
    const response: GraphPathsResponse = {
      paths: [{ nodes: [entity('ent1', '节点1'), entity('ent2', '节点2')], edges: [relation], length: 1 }],
      truncated: false,
    }
    api.findPaths.mockResolvedValue(response)
    const onPaths = vi.fn()
    const onPathFocus = vi.fn()
    await renderPaths({ initialFrom: 'ent1', initialTo: 'ent2', onPaths, onPathFocus })
    await click(buttonByText(modal(), '查询路径')!)
    expect(onPaths).toHaveBeenCalledWith(response)
    expect(modal().textContent).toContain('1 步')
    expect(modal().textContent).toContain('节点1')
    expect(modal().textContent).toContain('KNOWS')
    const pathRow = modal().querySelector<HTMLElement>('[data-path-index="0"]')
    expect(pathRow).not.toBeNull()
    await click(pathRow!)
    expect(onPathFocus).toHaveBeenCalledWith(response.paths[0])
  })

  it('shows the truncated alert and the empty state', async () => {
    api.findPaths.mockResolvedValue({ paths: [], truncated: true })
    await renderPaths({ initialFrom: 'ent1', initialTo: 'ent2' })
    await click(buttonByText(modal(), '查询路径')!)
    expect(modal().textContent).toContain('结果已按数量上限或最大深度截断')
    expect(modal().textContent).toContain('没有找到符合条件的路径')
  })

  it('maps query_timeout and 404 to dedicated messages', async () => {
    api.findPaths.mockRejectedValue(new HttpError(504, 'query_timeout', 'timeout'))
    await renderPaths({ initialFrom: 'ent1', initialTo: 'ent2' })
    await click(buttonByText(modal(), '查询路径')!)
    expect(modal().textContent).toContain('查询超时，请缩小深度/数量或稍后重试')

    api.findPaths.mockRejectedValue(new HttpError(404, 'not_found', 'node not found'))
    await click(buttonByText(modal(), '查询路径')!)
    expect(modal().textContent).toContain('节点不存在或不可见')
  })
})

describe('SubgraphModal', () => {
  const renderSubgraph = (overrides: Record<string, unknown> = {}) =>
    render(
      createElement(SubgraphModal, {
        graphId: 'g1',
        nodes,
        edges,
        tags,
        open: true,
        onClose: vi.fn(),
        onSubgraph: vi.fn(),
        ...overrides,
      }),
    )

  it('requires at least one start node', async () => {
    await renderSubgraph()
    await click(buttonByText(modal(), '查询子图')!)
    expect(api.fetchSubgraph).not.toHaveBeenCalled()
    expect(modal().textContent).toContain('请至少选择一个起点')
  })

  it('prefills the current selection and submits with contract defaults', async () => {
    await renderSubgraph({ initialStartIds: ['ent1', 'ent2'] })
    await click(buttonByText(modal(), '查询子图')!)
    expect(api.fetchSubgraph).toHaveBeenCalledWith('g1', {
      start_ids: ['ent1', 'ent2'],
      depth: 1,
      direction: 'both',
      limit: 200,
    })
  })

  it('reports the response, shows counts and the truncated alert', async () => {
    const response: GraphSubgraphResponse = {
      nodes: [entity('ent1', '节点1'), entity('ent2', '节点2')],
      edges: [relation],
      truncated: true,
    }
    api.fetchSubgraph.mockResolvedValue(response)
    const onSubgraph = vi.fn()
    await renderSubgraph({ initialStartIds: ['ent1'], onSubgraph })
    await click(buttonByText(modal(), '查询子图')!)
    expect(onSubgraph).toHaveBeenCalledWith(response)
    expect(modal().textContent).toContain('共 2 个节点、1 条关系')
    expect(modal().textContent).toContain('结果已按节点上限截断')
  })

  it('shows the empty state and the timeout message', async () => {
    await renderSubgraph({ initialStartIds: ['ent1'] })
    await click(buttonByText(modal(), '查询子图')!)
    expect(modal().textContent).toContain('没有符合条件的节点')

    api.fetchSubgraph.mockRejectedValue(new HttpError(504, 'query_timeout', 'timeout'))
    await click(buttonByText(modal(), '查询子图')!)
    expect(modal().textContent).toContain('查询超时，请缩小深度/数量或稍后重试')
  })
})
