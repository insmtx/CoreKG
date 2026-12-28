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

const ontologyApi = vi.hoisted(() => ({ getGraphOntologyView: vi.fn() }))
vi.mock('../src/api/v3/domains/ontology', () => ontologyApi)

import { GraphInspector } from '../src/v3/pages/graph/GraphInspector'
import { NodeExplorer } from '../src/v3/pages/graph/NodeExplorer'
import { HttpError } from '../src/api/v3/client'
import type { GraphUndoEntry } from '../src/v3/pages/graph/useGraphUndo'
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

const source = { layer: 'customer', version: 1, ontology_public_id: 'o1', family_public_id: null }
const eovClass = (key: string, name: string) => ({
  key,
  name,
  description: '',
  parent_key: null,
  deprecated: false,
  inherited: false,
  source,
  properties: [],
})
const eovView = {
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
}

const fact = {
  public_id: 'fct1',
  subject: 'ent1',
  predicate: 'age',
  value: { type: 'number', value: 42 },
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: null,
  visibility: 'space',
  status: 'published',
  confidence: null,
  version: 1,
  change_kind: 'publish',
  changed_by: null,
  reason: '',
  recorded_at: '2026-12-01T00:00:00.000Z',
  superseded_at: null,
}

const knowledgeEvent = {
  public_id: 'evt1',
  event_type: 'MEETING',
  subject: 'ent1',
  occurred_at: '2026-12-01T08:00:00.000Z',
  properties: {},
  visibility: 'space',
  status: 'published',
  confidence: null,
  version: 1,
  change_kind: 'publish',
  changed_by: null,
  reason: '',
  recorded_at: '2026-12-01T00:00:00.000Z',
  superseded_at: null,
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

function confirmModal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal-confirm')
  expect(element).not.toBeNull()
  return element!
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
    facts: [fact],
    events: [knowledgeEvent],
    aliases: [{ public_id: 'al1', alias: 'Alicia', source: 'manual', created_at: '2026-12-01T00:00:00.000Z' }],
  })
  api.listNodeAliases.mockResolvedValue({ items: [] })
  api.updateNode.mockResolvedValue({ ...node, version: 2 })
  api.updateRelation.mockResolvedValue({ ...relation, version: 2 })
  api.deprecate.mockResolvedValue(undefined)
  api.deleteObject.mockResolvedValue(undefined)
  api.listNodes.mockResolvedValue({
    items: [node, { ...node, public_id: 'ent2', name: 'Bob', visibility: 'restricted' }],
  })
  api.listTags.mockResolvedValue({ version: 1, items: [{ tag_id: 10, tag_name: 'Person', description: '', properties: [] }] })
  api.listEdges.mockResolvedValue({ version: 1, items: [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }] })
  api.listSourceCandidates.mockResolvedValue({
    items: [
      {
        candidate_public_id: 'cand1',
        run_public_id: 'run1',
        target_type: 'entity',
        target_public_id: 'ent1',
        link_kind: 'created',
        publish_record_public_id: null,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ],
  })
  ontologyApi.getGraphOntologyView.mockResolvedValue(eovView)
  api.searchGraphNodes.mockResolvedValue({ items: [], next_cursor: null, degraded: [] })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

function renderInspector(overrides: Record<string, unknown> = {}) {
  return render(
    createElement(GraphInspector, {
      graphId: 'g1',
      namespaceId: 's1',
      nodes: [node],
      selectedNode: node,
      selectedRelation: null,
      edges: [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }],
      onChanged: vi.fn(),
      onRemoved: vi.fn(),
      onSelectRelation: vi.fn(),
      ...overrides,
    }),
  )
}

describe('GraphInspector class/visibility editing (task 3.2)', () => {
  it('unchanged class/visibility keep the legacy name+properties patch', async () => {
    const container = await renderInspector()
    await click(buttonByText(container, '保存')!)
    expect(api.updateNode).toHaveBeenCalledWith('g1', 'ent1', { name: 'Alice', properties: {} })
  })

  it('submits changed class and visibility from the EOV options', async () => {
    const container = await renderInspector()
    await chooseSelect(container, 0, 'Organization')
    await chooseSelect(container, 1, '受限')
    await click(buttonByText(container, '保存')!)
    expect(api.updateNode).toHaveBeenCalledWith('g1', 'ent1', {
      name: 'Alice',
      properties: {},
      class: 'Organization',
      visibility: 'restricted',
    })
  })

  it('shows affected objects on 409 class_change_blocked and keeps the form', async () => {
    const onChanged = vi.fn()
    api.updateNode.mockRejectedValue(
      new HttpError(409, 'class_change_blocked', 'class change blocked', {
        affected: [{ target_type: 'relation', public_id: 'rel1', reasons: ['关系类型不兼容'] }],
      }),
    )
    const container = await renderInspector({ onChanged })
    await chooseSelect(container, 0, 'Organization')
    await click(buttonByText(container, '保存')!)
    expect(container.textContent).toContain('改类被阻止')
    expect(container.textContent).toContain('rel1')
    expect(container.textContent).toContain('关系类型不兼容')
    expect(buttonByText(container, '保存')).toBeDefined()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('records an undo entry whose undo restores the before snapshot', async () => {
    const entries: GraphUndoEntry[] = []
    const container = await renderInspector({ onRecordUndo: (entry: GraphUndoEntry) => entries.push(entry) })
    await chooseSelect(container, 1, '受限')
    await click(buttonByText(container, '保存')!)
    expect(entries).toHaveLength(1)
    await entries[0]!.undo()
    expect(api.updateNode).toHaveBeenLastCalledWith('g1', 'ent1', {
      name: 'Alice',
      properties: {},
      class: 'Person',
      visibility: 'space',
    })
  })

  it('relation save carries changed visibility', async () => {
    const container = await render(
      createElement(GraphInspector, {
        graphId: 'g1',
        namespaceId: 's1',
        nodes: [node],
        selectedNode: null,
        selectedRelation: relation,
        edges: [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }],
        onChanged: vi.fn(),
        onRemoved: vi.fn(),
        onSelectRelation: vi.fn(),
      }),
    )
    await chooseSelect(container, 1, '受限')
    await click(buttonByText(container, '保存')!)
    expect(api.updateRelation).toHaveBeenCalledWith(
      'g1',
      'rel1',
      expect.objectContaining({ visibility: 'restricted' }),
    )
  })

  it('hard-deletes the node after confirmation and keeps deprecate separate', async () => {
    const onRemoved = vi.fn()
    const container = await renderInspector({ onRemoved })
    await click(buttonByText(container, '删除节点')!)
    expect(api.deleteObject).not.toHaveBeenCalled()
    await click(buttonByText(confirmModal(), '删除')!)
    expect(api.deleteObject).toHaveBeenCalledWith('entity', 'ent1')
    expect(onRemoved).toHaveBeenCalledTimes(1)
    expect(api.deprecate).not.toHaveBeenCalled()
  })

  it('delete-undo recreates with a new public_id; redo deletes it and the next undo recreates again', async () => {
    const entries: GraphUndoEntry[] = []
    api.createNode
      .mockResolvedValueOnce({ ...node, public_id: 'new1' })
      .mockResolvedValueOnce({ ...node, public_id: 'new2' })
    const container = await renderInspector({ onRecordUndo: (entry: GraphUndoEntry) => entries.push(entry) })
    await click(buttonByText(container, '删除节点')!)
    await click(buttonByText(confirmModal(), '删除')!)
    expect(entries).toHaveLength(1)
    await entries[0]!.undo()
    expect(api.createNode).toHaveBeenCalledWith('g1', {
      tag_id: 10,
      name: 'Alice',
      properties: {},
    })
    await entries[0]!.redo()
    expect(api.deleteObject).toHaveBeenLastCalledWith('entity', 'new1')
    await entries[0]!.undo()
    expect(api.createNode).toHaveBeenCalledTimes(2)
    await entries[0]!.redo()
    expect(api.deleteObject).toHaveBeenLastCalledWith('entity', 'new2')
  })

  it('delete relation undo/redo/undo recreates and reapplies visibility after redo', async () => {
    const entries: GraphUndoEntry[] = []
    const restricted = { ...relation, visibility: 'restricted' }
    api.createRelation
      .mockResolvedValueOnce({ ...restricted, public_id: 'relNew1' })
      .mockResolvedValueOnce({ ...restricted, public_id: 'relNew2' })
    const container = await render(
      createElement(GraphInspector, {
        graphId: 'g1',
        namespaceId: 's1',
        nodes: [node],
        selectedNode: null,
        selectedRelation: restricted,
        edges: [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }],
        onChanged: vi.fn(),
        onRemoved: vi.fn(),
        onSelectRelation: vi.fn(),
        onRecordUndo: (entry: GraphUndoEntry) => entries.push(entry),
      }),
    )
    await click(buttonByText(container, '删除关系')!)
    await click(buttonByText(confirmModal(), '删除')!)
    expect(entries).toHaveLength(1)
    await entries[0]!.undo()
    expect(api.createRelation).toHaveBeenCalledTimes(1)
    expect(api.updateRelation).toHaveBeenLastCalledWith('g1', 'relNew1', { visibility: 'restricted' })
    await entries[0]!.redo()
    expect(api.deleteObject).toHaveBeenLastCalledWith('relation', 'relNew1')
    await entries[0]!.undo()
    expect(api.createRelation).toHaveBeenCalledTimes(2)
    expect(api.updateRelation).toHaveBeenLastCalledWith('g1', 'relNew2', { visibility: 'restricted' })
    await entries[0]!.redo()
    expect(api.deleteObject).toHaveBeenLastCalledWith('relation', 'relNew2')
  })

  it('retrying a failed delete-undo skips the completed create step (M4)', async () => {
    const entries: GraphUndoEntry[] = []
    api.listNodeAliases.mockResolvedValue({
      items: [{ public_id: 'al1', alias: 'Alicia', source: 'manual', created_at: '2026-12-01T00:00:00.000Z' }],
    })
    api.createNode.mockResolvedValue({ ...node, public_id: 'new1' })
    api.addNodeAlias
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ public_id: 'al2', alias: 'Alicia', source: 'manual', created_at: '2026-12-01T00:00:00.000Z' })
    const container = await renderInspector({ onRecordUndo: (entry: GraphUndoEntry) => entries.push(entry) })
    await click(buttonByText(container, '删除节点')!)
    await click(buttonByText(confirmModal(), '删除')!)
    await expect(entries[0]!.undo()).rejects.toThrow('boom')
    expect(api.createNode).toHaveBeenCalledTimes(1)
    await entries[0]!.undo()
    expect(api.createNode).toHaveBeenCalledTimes(1)
    expect(api.addNodeAlias).toHaveBeenCalledTimes(2)
    expect(api.addNodeAlias).toHaveBeenLastCalledWith('new1', 'Alicia')
    await entries[0]!.redo()
    expect(api.deleteObject).toHaveBeenLastCalledWith('entity', 'new1')
  })

  it('alias add/remove record inverse undo entries with fresh ids', async () => {
    const entries: GraphUndoEntry[] = []
    api.addNodeAlias
      .mockResolvedValueOnce({ public_id: 'al2', alias: 'Ali', source: 'manual', created_at: '2026-12-01T00:00:00.000Z' })
      .mockResolvedValueOnce({ public_id: 'al3', alias: 'Ali', source: 'manual', created_at: '2026-12-01T00:00:00.000Z' })
    api.listNodeAliases.mockResolvedValue({
      items: [{ public_id: 'al1', alias: 'Alicia', source: 'manual', created_at: '2026-12-01T00:00:00.000Z' }],
    })
    const container = await renderInspector({ onRecordUndo: (entry: GraphUndoEntry) => entries.push(entry) })

    await setInput(container, 'input[placeholder="输入别名"]', 'Ali')
    await click(buttonByText(container, '添加别名')!)
    expect(entries).toHaveLength(1)
    await entries[0]!.undo()
    expect(api.removeNodeAlias).toHaveBeenLastCalledWith('ent1', 'al2')
    await entries[0]!.redo()
    expect(api.addNodeAlias).toHaveBeenLastCalledWith('ent1', 'Ali')
    await entries[0]!.undo()
    expect(api.removeNodeAlias).toHaveBeenLastCalledWith('ent1', 'al3')

    await click(buttonByText(container, '删除')!)
    await click(buttonByText(confirmModal(), '移除')!)
    expect(entries).toHaveLength(2)
    await entries[1]!.undo()
    expect(api.addNodeAlias).toHaveBeenLastCalledWith('ent1', 'Alicia')
  })

  it('relation update undo restores the full before snapshot', async () => {
    const entries: GraphUndoEntry[] = []
    const container = await render(
      createElement(GraphInspector, {
        graphId: 'g1',
        namespaceId: 's1',
        nodes: [node],
        selectedNode: null,
        selectedRelation: relation,
        edges: [{ edge_id: 7, name: 'KNOWS', source_tag_id: null, target_tag_id: null }],
        onChanged: vi.fn(),
        onRemoved: vi.fn(),
        onSelectRelation: vi.fn(),
        onRecordUndo: (entry: GraphUndoEntry) => entries.push(entry),
      }),
    )
    await chooseSelect(container, 1, '受限')
    await click(buttonByText(container, '保存')!)
    expect(entries).toHaveLength(1)
    await entries[0]!.undo()
    expect(api.updateRelation).toHaveBeenLastCalledWith('g1', 'rel1', {
      type_id: 7,
      properties: {},
      valid_from: '2026-01-01T00:00:00.000Z',
      valid_to: null,
      visibility: 'space',
    })
    await entries[0]!.redo()
    expect(api.updateRelation).toHaveBeenLastCalledWith(
      'g1',
      'rel1',
      expect.objectContaining({ visibility: 'restricted' }),
    )
  })
})

describe('NodeExplorer table filters and detail (task 3.2)', () => {
  it('filters by visibility client-side and passes as_of to listNodes', async () => {
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    expect(container.textContent).toContain('Alice')
    expect(container.textContent).toContain('Bob')
    const callsBefore = api.listNodes.mock.calls.length
    await chooseSelect(container, 1, '受限')
    expect(container.textContent).not.toContain('Alice')
    expect(container.textContent).toContain('Bob')
    expect(api.listNodes.mock.calls.length).toBe(callsBefore)

    await setInput(container, 'input[type="date"]', '2026-12-01')
    expect(api.listNodes).toHaveBeenLastCalledWith('g1', {
      q: undefined,
      tagId: undefined,
      asOf: '2026-12-01T23:59:59.999Z',
      limit: 200,
    })
  })

  it('drawer shows aliases, facts, events and source candidates', async () => {
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await click(container.querySelector('tbody tr')!)
    expect(api.listSourceCandidates).toHaveBeenCalledWith('g1', {
      target_type: 'entity',
      target_public_id: 'ent1',
    })
    const drawer = document.body.querySelector('.ant-drawer-body')!
    expect(drawer.textContent).toContain('Alicia')
    expect(drawer.textContent).toContain('age')
    expect(drawer.textContent).toContain('MEETING')
    expect(drawer.textContent).toContain('cand1')
  })

  it('degrades gracefully when source candidates fail to load', async () => {
    api.listSourceCandidates.mockRejectedValue(new Error('boom'))
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    await click(container.querySelector('tbody tr')!)
    const drawer = document.body.querySelector('.ant-drawer-body')!
    expect(drawer.textContent).toContain('来源候选加载失败')
    expect(drawer.textContent).toContain('Alicia')
  })

  it('ignores stale source-candidate/detail responses when opening A then B quickly (M3)', async () => {
    let resolveSlow: ((value: { items: unknown[] }) => void) | undefined
    api.listSourceCandidates
      .mockImplementationOnce(
        () =>
          new Promise<{ items: unknown[] }>((resolve) => {
            resolveSlow = resolve
          }),
      )
      .mockResolvedValueOnce({
        items: [
          {
            candidate_public_id: 'cand2',
            run_public_id: 'run2',
            target_type: 'entity',
            target_public_id: 'ent2',
            link_kind: 'created',
            publish_record_public_id: null,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      })
    api.getNode.mockImplementation(async (_graphId: string, id: string) => ({
      ...node,
      public_id: id,
      name: id === 'ent1' ? 'Alice' : 'Bob',
      outgoing: [],
      incoming: [],
      evidence: [],
      facts: [],
      events: [],
      aliases: [],
    }))
    const container = await render(createElement(NodeExplorer, { graphId: 'g1' }))
    const rows = container.querySelectorAll('tbody tr')
    await click(rows[0]!)
    await click(rows[1]!)
    await act(async () => {
      resolveSlow?.({
        items: [
          {
            candidate_public_id: 'cand1',
            run_public_id: 'run1',
            target_type: 'entity',
            target_public_id: 'ent1',
            link_kind: 'created',
            publish_record_public_id: null,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      })
    })
    await flush()
    const drawer = document.body.querySelector('.ant-drawer')!
    expect(drawer.textContent).toContain('cand2')
    expect(drawer.textContent).not.toContain('cand1')
    expect(drawer.textContent).toContain('Bob')
    expect(drawer.textContent).not.toContain('Alice')
  })
})
