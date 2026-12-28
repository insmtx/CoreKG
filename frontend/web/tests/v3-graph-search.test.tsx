import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  getNode: vi.fn(),
  listNodeAliases: vi.fn(),
  addNodeAlias: vi.fn(),
  removeNodeAlias: vi.fn(),
  updateNode: vi.fn(),
  updateRelation: vi.fn(),
  deprecate: vi.fn(),
  deleteObject: vi.fn(),
  createNode: vi.fn(),
  createRelation: vi.fn(),
  listEdges: vi.fn(),
  listNodes: vi.fn(),
  listTags: vi.fn(),
  neighbors: vi.fn(),
  listSourceCandidates: vi.fn(),
  searchGraphNodes: vi.fn(),
}))
vi.mock('../src/api/v3/domains/graph', () => api)

import { NodeExplorer } from '../src/v3/pages/graph/NodeExplorer'
import { initTestI18n } from './i18n'

const node = {
  public_id: 'ent1',
  tag_id: 10,
  class: 'Person',
  name: 'Alice',
  properties: {},
  visibility: 'space',
  status: 'published',
  confidence: null,
  version: 1,
}

const searchHit = {
  kind: 'entity',
  public_id: 'ent1',
  title: 'Alice',
  content: 'Alice graph content',
  score: 0.87,
  evidence: [
    {
      public_id: 'ev1',
      type: 'document_passage',
      page: 1,
      block_id: 'b1',
      content: 'evidence summary',
    },
  ],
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
    root.render(createElement(MemoryRouter, null, createElement(App, null, element)))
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

async function chooseSelect(root: ParentNode, index: number, optionText: string) {
  const selector = root.querySelectorAll<HTMLElement>('.ant-select-selector')[index]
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

const SEARCH_INPUT = 'input[placeholder="搜索图谱内容（实体/关系/事实/事件）"]'

async function submitSearch(container: HTMLElement, query: string) {
  await setInput(container, SEARCH_INPUT, query)
  await click(buttonByText(container, '搜索图谱')!)
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  api.getNode.mockResolvedValue({
    ...node,
    outgoing: [],
    incoming: [],
    evidence: [],
    facts: [],
    events: [],
    aliases: [],
  })
  api.listNodeAliases.mockResolvedValue({ items: [] })
  api.listNodes.mockResolvedValue({ items: [node] })
  api.listTags.mockResolvedValue({ version: 1, items: [{ tag_id: 10, tag_name: 'Person', description: '', properties: [] }] })
  api.listEdges.mockResolvedValue({ version: 1, items: [] })
  api.listSourceCandidates.mockResolvedValue({ items: [] })
  api.searchGraphNodes.mockResolvedValue({ items: [], next_cursor: null, degraded: [] })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  vi.clearAllMocks()
})

describe('NodeExplorer graph search (task 3.3)', () => {
  it('submits a keyword search and renders kind/title/content/score/evidence', async () => {
    api.searchGraphNodes.mockResolvedValue({ items: [searchHit], next_cursor: null, degraded: [] })
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(container, 'alice')
    expect(api.searchGraphNodes).toHaveBeenCalledWith(
      'g1',
      expect.objectContaining({ query: 'alice', mode: 'keyword' }),
    )
    expect(container.textContent).toContain('检索结果')
    expect(container.textContent).toContain('Alice graph content')
    expect(container.textContent).toContain('0.87')
    expect(container.textContent).toContain('evidence summary')
    expect(container.textContent).toContain('实体')
    // The node table stays in place.
    expect(api.listNodes).toHaveBeenCalled()
  })

  it('passes the selected mode and as_of to the search helper', async () => {
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await chooseSelect(container, 2, '混合')
    await setInput(container, 'input[type="date"]', '2026-12-01')
    await submitSearch(container, 'alice')
    expect(api.searchGraphNodes).toHaveBeenLastCalledWith(
      'g1',
      expect.objectContaining({
        query: 'alice',
        mode: 'hybrid',
        as_of: '2026-12-01T23:59:59.999Z',
      }),
    )
  })

  it('loads more results with the returned cursor', async () => {
    api.searchGraphNodes
      .mockResolvedValueOnce({ items: [searchHit], next_cursor: 'c1', degraded: [] })
      .mockResolvedValueOnce({
        items: [{ ...searchHit, kind: 'fact', public_id: 'fct1', title: 'age fact', content: 'fact content' }],
        next_cursor: null,
        degraded: [],
      })
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(container, 'alice')
    expect(container.textContent).toContain('Alice graph content')
    await click(buttonByText(container, '加载更多')!)
    expect(api.searchGraphNodes).toHaveBeenLastCalledWith(
      'g1',
      expect.objectContaining({ query: 'alice', cursor: 'c1' }),
    )
    expect(container.textContent).toContain('fact content')
    expect(buttonByText(container, '加载更多')).toBeUndefined()
  })

  it('shows a stale-index alert for index_stale_fallback and a generic degraded alert otherwise', async () => {
    api.searchGraphNodes.mockResolvedValue({ items: [searchHit], next_cursor: null, degraded: ['index_stale_fallback'] })
    const stale = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(stale, 'alice')
    expect(stale.textContent).toContain('索引可能过期')

    api.searchGraphNodes.mockResolvedValue({ items: [searchHit], next_cursor: null, degraded: ['vector_unavailable'] })
    const degraded = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(degraded, 'alice')
    expect(degraded.textContent).toContain('检索已降级')
    expect(degraded.textContent).not.toContain('索引可能过期')
  })

  it('shows empty and failure states', async () => {
    const empty = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(empty, 'nothing')
    expect(empty.textContent).toContain('没有匹配的图谱内容')

    api.searchGraphNodes.mockRejectedValue(new Error('boom'))
    const failed = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(failed, 'alice')
    expect(failed.textContent).toContain('图谱检索失败')
  })

  it('opens the node detail drawer when clicking an entity result', async () => {
    api.searchGraphNodes.mockResolvedValue({ items: [searchHit], next_cursor: null, degraded: [] })
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(container, 'alice')
    const aliceButtons = Array.from(container.querySelectorAll('button')).filter(
      (button) => button.textContent === 'Alice',
    )
    expect(aliceButtons.length).toBeGreaterThanOrEqual(2)
    await click(aliceButtons[aliceButtons.length - 1]!)
    expect(api.getNode).toHaveBeenCalledWith('g1', 'ent1')
    const drawer = document.body.querySelector('.ant-drawer')!
    expect(drawer.textContent).toContain('Alice')
  })

  it('clearing the query resets the results without another request', async () => {
    api.searchGraphNodes.mockResolvedValue({ items: [searchHit], next_cursor: null, degraded: [] })
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await submitSearch(container, 'alice')
    expect(container.textContent).toContain('Alice graph content')
    const calls = api.searchGraphNodes.mock.calls.length
    await submitSearch(container, '')
    expect(api.searchGraphNodes.mock.calls.length).toBe(calls)
    expect(container.textContent).not.toContain('Alice graph content')
    expect(container.textContent).not.toContain('检索结果')
  })
})
