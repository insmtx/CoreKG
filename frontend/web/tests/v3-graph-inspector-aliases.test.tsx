import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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
}))
vi.mock('../src/api/v3/domains/graph', () => api)

const ontologyApi = vi.hoisted(() => ({ getGraphOntologyView: vi.fn() }))
vi.mock('../src/api/v3/domains/ontology', () => ontologyApi)

const relation = {
  public_id: 'rel1',
  type_id: 10,
  type: 'EMPLOYED_BY',
  subject: 'ent1',
  object: 'ent2',
  properties: {},
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: null,
  visibility: 'space',
  status: 'published',
  version: 1,
}

import { GraphInspector } from '../src/v3/pages/graph/GraphInspector'
import { HttpError } from '../src/api/v3/client'
import { initTestI18n } from './i18n'

beforeAll(async () => {
  await initTestI18n()
})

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

async function renderInspector(readOnly = false) {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          App,
          null,
          createElement(GraphInspector, {
            graphId: 'g1',
            namespaceId: 's1',
            nodes: [node],
            selectedNode: node,
            selectedRelation: null,
            edges: [],
            readOnly,
            onChanged: vi.fn(),
            onRemoved: vi.fn(),
            onSelectRelation: vi.fn(),
          }),
        ),
      ),
    )
  })
  await flush()
  return container
}

async function renderRelation() {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          App,
          null,
          createElement(GraphInspector, {
            graphId: 'g1',
            namespaceId: 's1',
            nodes: [node],
            selectedNode: null,
            selectedRelation: relation,
            edges: [{ edge_id: 10, name: 'EMPLOYED_BY', source_tag_id: null, target_tag_id: null }],
            onChanged: vi.fn(),
            onRemoved: vi.fn(),
            onSelectRelation: vi.fn(),
          }),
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

beforeEach(() => {
  api.getNode.mockResolvedValue({ ...node, outgoing: [], incoming: [], evidence: [] })
  api.listNodeAliases.mockResolvedValue({
    items: [{ public_id: 'al1', alias: 'Alicia', source: 'manual', created_at: '2026-12-27T00:00:00.000Z' }],
  })
  api.addNodeAlias.mockResolvedValue({
    public_id: 'al2',
    alias: 'Ali',
    source: 'manual',
    created_at: '2026-12-27T00:00:00.000Z',
  })
  api.removeNodeAlias.mockResolvedValue(undefined)
  api.updateRelation.mockResolvedValue({ ...relation, version: 2 })
  // Default: no bound EOV → free JSON/text editing keeps working.
  ontologyApi.getGraphOntologyView.mockRejectedValue(new Error('unbound'))
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('GraphInspector node aliases', () => {
  it('lists aliases and links to the operation history of the node', async () => {
    const container = await renderInspector()
    expect(api.listNodeAliases).toHaveBeenCalledWith('ent1')
    expect(container.textContent).toContain('Alicia')
    const link = Array.from(container.querySelectorAll('a')).find((item) =>
      item.textContent?.includes('操作历史'),
    )
    expect(link?.getAttribute('href')).toBe('/namespaces/s1/graph/resolutions?id=g1&entity=ent1')
  })

  it('adds an alias through the entity alias API and reloads the list', async () => {
    const container = await renderInspector()
    await setInput(container, 'input[placeholder="输入别名"]', 'Ali')
    const addButton = buttonByText(container, '添加别名')
    expect(addButton).toBeDefined()
    await click(addButton!)
    expect(api.addNodeAlias).toHaveBeenCalledWith('ent1', 'Ali')
    expect(api.listNodeAliases).toHaveBeenCalledTimes(2)
  })

  it('removes an alias only after confirming the modal', async () => {
    const container = await renderInspector()
    const removeButton = buttonByText(container, '删除')
    expect(removeButton).toBeDefined()
    await click(removeButton!)
    expect(api.removeNodeAlias).not.toHaveBeenCalled()
    const confirm = document.body.querySelector<HTMLElement>('.ant-modal-confirm')
    expect(confirm).not.toBeNull()
    expect(confirm!.textContent).toContain('移除别名「Alicia」？')
    const ok = buttonByText(confirm!, '移除')
    expect(ok).toBeDefined()
    await click(ok!)
    expect(api.removeNodeAlias).toHaveBeenCalledWith('ent1', 'al1')
  })

  it('hides alias mutations in read-only mode but keeps the list', async () => {
    const container = await renderInspector(true)
    expect(container.textContent).toContain('Alicia')
    expect(buttonByText(container, '添加别名')).toBeUndefined()
    expect(buttonByText(container, '删除')).toBeUndefined()
  })

  it('degrades to free JSON editing when no EOV is bound', async () => {
    const container = await renderInspector()
    expect(ontologyApi.getGraphOntologyView).toHaveBeenCalledWith('g1')
    // No EOV fields, but the free-form properties textarea remains editable.
    expect(container.textContent).not.toContain('按生效本体编辑属性')
    expect(container.querySelector('textarea')).not.toBeNull()
    expect(buttonByText(container, '保存')).toBeDefined()
  })

  it('relation save surfaces ontology_rule_violation details in an alert', async () => {
    api.updateRelation.mockRejectedValue(new HttpError(422, 'ontology_rule_violation', 'rule', {
      violations: [{ rule_id: 5, rule_kind: 'cardinality', field: 'object', message: 'too many targets' }],
    }))
    const container = await renderRelation()
    await click(buttonByText(container, '保存')!)
    expect(container.textContent).toContain('本体规则校验未通过')
    expect(container.textContent).toContain('cardinality')
    expect(container.textContent).toContain('too many targets')
  })
})
