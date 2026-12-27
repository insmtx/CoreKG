import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '../src/api/v3/client'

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
  changed_by: 'usr1',
  reason: '',
  recorded_at: '2026-01-01T00:00:00.000Z',
  superseded_at: null,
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
  getFact: vi.fn(),
  getEvent: vi.fn(),
  updateFact: vi.fn(),
  updateEvent: vi.fn(),
  deprecateFact: vi.fn(),
  deprecateEvent: vi.fn(),
  listFactRevisions: vi.fn(),
  listEventRevisions: vi.fn(),
  getNodeTimeline: vi.fn(),
}))
vi.mock('../src/api/v3/domains/graph', () => api)

const ontologyApi = vi.hoisted(() => ({ getGraphOntologyView: vi.fn() }))
vi.mock('../src/api/v3/domains/ontology', () => ontologyApi)

const localSource = { layer: 'customer', version: 1, ontology_public_id: 'ontL', family_public_id: null }
const ontologyView = {
  current: {
    eov_public_id: 'eov1',
    content_hash: 'hash-1',
    schema_version: 2,
    created_at: '2026-01-01T00:00:00.000Z',
    members: [],
    classes: [
      {
        key: 'person', name: 'Person', description: '', parent_key: null,
        deprecated: false, inherited: false, source: localSource,
        properties: [
          { key: 'level', name: 'Level', type: 'string', required: true, enum_values: ['junior', 'senior'], is_identifier: false, source: localSource },
          { key: 'age', name: 'Age', type: 'number', required: false, enum_values: null, is_identifier: false, source: localSource },
        ],
      },
    ],
    relations: [],
    rules: [],
  },
  history: [],
}

import { GraphInspector } from '../src/v3/pages/graph/GraphInspector'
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

async function openTab(container: ParentNode, label: string) {
  const tab = Array.from(container.querySelectorAll('.ant-tabs-tab')).find((item) =>
    item.textContent?.includes(label),
  )
  expect(tab).toBeDefined()
  await click(tab!)
}

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal')
  expect(element).not.toBeNull()
  return element!
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

async function setTextareaValue(area: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await act(() => {
    setter?.call(area, value)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

beforeEach(() => {
  api.getNode.mockResolvedValue({
    ...node,
    outgoing: [],
    incoming: [],
    evidence: [],
    facts: [fact],
    events: [],
    aliases: [],
  })
  api.listNodeAliases.mockResolvedValue({ items: [] })
  api.updateFact.mockResolvedValue({ ...fact, version: 2 })
  api.deprecateFact.mockResolvedValue({ ...fact, status: 'deprecated', version: 2 })
  api.getFact.mockResolvedValue({
    fact: { ...fact, version: 2, value: { type: 'number', value: 44 } },
    evidence: [],
    source_candidates: [],
  })
  api.updateNode.mockResolvedValue({ ...node, version: 2 })
  // Default: no bound EOV → free JSON/text editing (graceful degradation).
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

describe('GraphInspector knowledge tabs', () => {
  it('shows the node facts and edits one with the optimistic-lock version', async () => {
    const container = await renderInspector()
    await openTab(container, '事实')
    expect(container.textContent).toContain('age')
    await click(buttonByText(container, '编辑')!)
    const valueInput = Array.from(modal().querySelectorAll('input')).find(
      (input) => input.value === '42',
    )
    expect(valueInput).toBeDefined()
    await setInputValue(valueInput!, '43')
    await click(buttonByText(modal(), '保存')!)
    expect(api.updateFact).toHaveBeenCalledWith('fct1', {
      namespace_id: 's1',
      version: 1,
      value: { type: 'number', value: 43 },
      valid_from: '2026-01-01T00:00:00.000Z',
      valid_to: null,
    })
    // onSaved reloads the node detail so the tab reflects the new cognition.
    expect(api.getNode.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the modal open on version conflict and reloads the latest row on demand', async () => {
    api.updateFact.mockRejectedValueOnce(new HttpError(409, 'version_conflict', 'stale version'))
    const container = await renderInspector()
    await openTab(container, '事实')
    await click(buttonByText(container, '编辑')!)
    await click(buttonByText(modal(), '保存')!)
    expect(modal().textContent).toContain('版本冲突')
    expect(api.updateFact).toHaveBeenCalledTimes(1)
    await click(buttonByText(modal(), '加载最新')!)
    expect(api.getFact).toHaveBeenCalledWith('s1', 'fct1')
    await click(buttonByText(modal(), '保存')!)
    expect(api.updateFact).toHaveBeenLastCalledWith(
      'fct1',
      expect.objectContaining({ version: 2, value: { type: 'number', value: 44 } }),
    )
  })

  it('deprecates a fact only with a reason and forwards the version guard', async () => {
    const container = await renderInspector()
    await openTab(container, '事实')
    await click(buttonByText(container, '废弃')!)
    const ok = buttonByText(modal(), '废弃')!
    expect(ok.disabled).toBe(true)
    await setTextareaValue(modal().querySelector('textarea')!, 'outdated')
    expect(buttonByText(modal(), '废弃')!.disabled).toBe(false)
    await click(buttonByText(modal(), '废弃')!)
    expect(api.deprecateFact).toHaveBeenCalledWith('fct1', {
      namespace_id: 's1',
      reason: 'outdated',
      version: 1,
    })
  })

  it('hides fact mutations in read-only mode', async () => {
    const container = await renderInspector(true)
    await openTab(container, '事实')
    expect(container.textContent).toContain('age')
    expect(buttonByText(container, '编辑')).toBeUndefined()
    expect(buttonByText(container, '废弃')).toBeUndefined()
  })

  it('edits a time fact without truncating the time of day to midnight', async () => {
    const timeFact = {
      ...fact,
      value: { type: 'time', value: '2026-03-05T14:30:00.000Z' },
      valid_from: '2026-03-01T08:15:00.000Z',
      valid_to: '2026-03-31T18:45:00.000Z',
    }
    api.getNode.mockResolvedValue({
      ...node, outgoing: [], incoming: [], evidence: [], facts: [timeFact], events: [], aliases: [],
    })
    const container = await renderInspector()
    await openTab(container, '事实')
    await click(buttonByText(container, '编辑')!)
    // The datetime-local editors carry the full instant, not just the date.
    const inputs = Array.from(modal().querySelectorAll('input'))
    const valueInput = inputs.find((input) => input.value === '2026-03-05T14:30')
    expect(valueInput).toBeDefined()
    expect(valueInput!.type).toBe('datetime-local')
    const fromInput = inputs.find((input) => input.value === '2026-03-01T08:15')
    const toInput = inputs.find((input) => input.value === '2026-03-31T18:45')
    expect(fromInput?.type).toBe('datetime-local')
    expect(toInput?.type).toBe('datetime-local')
    await click(buttonByText(modal(), '保存')!)
    expect(api.updateFact).toHaveBeenCalledWith('fct1', {
      namespace_id: 's1',
      version: 1,
      value: { type: 'time', value: '2026-03-05T14:30:00.000Z' },
      valid_from: '2026-03-01T08:15:00.000Z',
      valid_to: '2026-03-31T18:45:00.000Z',
    })
  })

  it('edits an event occurred_at preserving the exact UTC instant', async () => {
    const event = {
      public_id: 'evt1',
      event_type: 'meeting',
      subject: 'ent1',
      occurred_at: '2026-04-10T09:05:00.000Z',
      properties: { place: 'HQ' },
      visibility: 'space',
      status: 'published',
      confidence: null,
      version: 1,
      change_kind: 'publish',
      changed_by: 'usr1',
      reason: '',
      recorded_at: '2026-04-10T09:05:00.000Z',
      superseded_at: null,
    }
    api.getNode.mockResolvedValue({
      ...node, outgoing: [], incoming: [], evidence: [], facts: [], events: [event], aliases: [],
    })
    api.updateEvent.mockResolvedValue({ ...event, version: 2 })
    const container = await renderInspector()
    await openTab(container, '事件')
    await click(buttonByText(container, '编辑')!)
    const inputs = Array.from(modal().querySelectorAll('input'))
    const occurredInput = inputs.find((input) => input.value === '2026-04-10T09:05')
    expect(occurredInput).toBeDefined()
    expect(occurredInput!.type).toBe('datetime-local')
    await click(buttonByText(modal(), '保存')!)
    expect(api.updateEvent).toHaveBeenCalledWith('evt1', {
      namespace_id: 's1',
      version: 1,
      event_type: 'meeting',
      occurred_at: '2026-04-10T09:05:00.000Z',
      properties: { place: 'HQ' },
    })
  })

  it('renders EOV class property fields with required markers and enum controls', async () => {
    ontologyApi.getGraphOntologyView.mockResolvedValue(ontologyView)
    const container = await renderInspector()
    expect(ontologyApi.getGraphOntologyView).toHaveBeenCalledWith('g1')
    expect(container.textContent).toContain('按生效本体编辑属性')
    expect(container.textContent).toContain('level (Level)')
    expect(container.textContent).toContain('必填')
    // Enum property renders a select; number property a numeric input.
    expect(container.querySelector('[aria-label="level"]')).not.toBeNull()
    const ageInput = container.querySelector<HTMLInputElement>('[aria-label="age"]')
    expect(ageInput?.type).toBe('number')
  })

  it('fact edit follows the subject class type/enum semantics and lists rule violations', async () => {
    ontologyApi.getGraphOntologyView.mockResolvedValue(ontologyView)
    const levelFact = { ...fact, public_id: 'fctL', predicate: 'level', value: { type: 'string', value: 'junior' } }
    api.getNode.mockResolvedValue({
      ...node, outgoing: [], incoming: [], evidence: [], facts: [levelFact], events: [], aliases: [],
    })
    api.updateFact.mockRejectedValue(new HttpError(422, 'ontology_rule_violation', 'rule', {
      violations: [{ rule_id: 7, rule_kind: 'enum', field: 'value', message: 'not an allowed value' }],
    }))
    const container = await renderInspector()
    await openTab(container, '事实')
    await click(buttonByText(container, '编辑')!)
    // EOV property semantics: required + enum hint, type locked to the property.
    expect(modal().textContent).toContain('仅可选枚举值')
    expect(modal().textContent).toContain('必填')
    expect(modal().querySelector('[aria-label="值"]')).not.toBeNull()
    await click(buttonByText(modal(), '保存')!)
    expect(modal().textContent).toContain('本体规则校验未通过')
    expect(modal().textContent).toContain('enum')
    expect(modal().textContent).toContain('not an allowed value')
    expect(modal().textContent).toContain('#7')
  })

  it('node save surfaces ontology_rule_violation details in an alert', async () => {
    ontologyApi.getGraphOntologyView.mockResolvedValue(ontologyView)
    api.updateNode.mockRejectedValue(new HttpError(422, 'ontology_rule_violation', 'rule', {
      violations: [{ rule_id: 3, rule_kind: 'required', field: 'properties.level', message: 'level is required' }],
    }))
    const container = await renderInspector()
    await click(buttonByText(container, '保存')!)
    expect(container.textContent).toContain('本体规则校验未通过')
    expect(container.textContent).toContain('required')
    expect(container.textContent).toContain('level is required')
  })
})
