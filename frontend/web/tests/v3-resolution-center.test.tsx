import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '../src/api/v3/client'

const candidate = {
  public_id: 'c1',
  entity_a: 'ent1',
  entity_b: 'ent2',
  entity_a_summary: {
    public_id: 'ent1',
    name: 'Alice',
    class_key: 'person',
    class_name: 'Person',
    aliases: ['Alicia'],
    properties: { city: 'Paris' },
    status: 'published',
    merged_into: null,
  },
  entity_b_summary: {
    public_id: 'ent2',
    name: 'Alicia',
    class_key: 'person',
    class_name: 'Person',
    aliases: [],
    properties: {},
    status: 'merged',
    merged_into: 'ent1',
  },
  score: 0.8,
  method: 'llm',
  status: 'proposed',
  explanation: {
    schema_version: 1,
    method: 'llm',
    score: 0.8,
    layers: [
      { layer: 1, method: 'exact_name', score: null, evidence: [] },
      { layer: 6, method: 'llm', score: 0.8, evidence: ['same city'] },
    ],
    negative_evidence: ["property 'note' conflicts"],
    llm: {
      decision: 'same',
      confidence: 0.8,
      supporting_evidence: ['same city'],
      contradicting_evidence: [],
      reason: 'likely the same person',
    },
    degraded: ['embedding_lookup_unavailable'],
  },
  match_input_hash: null,
  matcher_version: null,
  prompt_version: null,
  decided_at: null,
  decided_by: null,
  reason: null,
}

const mergeResult = {
  operation_public_id: 'op1',
  canonical_public_id: 'entKeep',
  affected: [{ target_type: 'entity', target_public_id: 'ent2', action: 'merge' }],
}

const operationSummary = {
  public_id: 'op1',
  operation_type: 'merge',
  status: 'partially_reverted',
  revert_status: 'conflict',
  reason: 'same person',
  actor_type: 'user',
  actor_public_id: 'usr9',
  created_at: '2026-12-27T00:00:00.000Z',
  reverses_operation_public_id: null,
  reverted_by_operation_public_id: null,
}

const operationDetail = {
  ...operationSummary,
  changes: [
    {
      target_type: 'relation',
      target_public_id: 'rel1',
      action: 'retarget',
      before_version: 1,
      after_version: 2,
      revert_status: 'conflict',
      revert_result: {
        current: {},
        diff: { properties: { expected: {}, actual: { note: 'external edit' } } },
      },
      diff: { subjectPublicId: { expected: 'ent1', actual: 'ent2' } },
    },
  ],
  revert_summary: null,
}

const revertPartial = {
  operation_status: 'partially_reverted',
  restored: [{ target_type: 'entity', target_public_id: 'ent1' }],
  conflicts: [
    {
      target: { target_type: 'relation', target_public_id: 'rel1' },
      diff: { properties: { expected: {}, actual: { note: 'external edit' } } },
    },
  ],
}

const api = vi.hoisted(() => ({
  listResolutionCandidates: vi.fn(),
  mergeResolutionCandidate: vi.fn(),
  rejectResolutionCandidate: vi.fn(),
  splitEntity: vi.fn(),
  mergeEntity: vi.fn(),
  listEntityOperations: vi.fn(),
  getEntityOperation: vi.fn(),
  revertEntityOperation: vi.fn(),
}))
vi.mock('../src/api/v3/domains/resolution', () => api)

const graphApi = vi.hoisted(() => ({
  getNode: vi.fn(),
  listNodeAliases: vi.fn(),
  listEntityFacts: vi.fn(),
  listEntityEvents: vi.fn(),
}))
vi.mock('../src/api/v3/domains/graph', () => graphApi)

import { ResolutionCenterPage } from '../src/v3/pages/graph/ResolutionCenterPage'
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

function LocationProbe() {
  const location = useLocation()
  return createElement('div', { 'data-testid': 'location' }, location.pathname + location.search)
}

async function renderPage(path: string) {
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
            createElement(Route, {
              path: '/namespaces/:id/graph/resolutions',
              element: createElement(ResolutionCenterPage),
            }),
            createElement(Route, {
              path: '/namespaces/:id/graph/detail',
              element: createElement(LocationProbe),
            }),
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

async function clickButton(root: ParentNode, text: string) {
  const button = buttonByText(root, text)
  expect(button, `button ${text}`).toBeDefined()
  await click(button!)
}

async function clickTab(root: ParentNode, text: string) {
  const tab = Array.from(root.querySelectorAll('.ant-tabs-tab')).find((item) =>
    item.textContent?.includes(text),
  )
  expect(tab, `tab ${text}`).toBeDefined()
  await click(tab!)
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

async function checkByLabel(root: ParentNode, label: string) {
  const wrapper = Array.from(root.querySelectorAll('label.ant-checkbox-wrapper')).find((item) =>
    item.textContent?.includes(label),
  )
  expect(wrapper, `checkbox ${label}`).toBeDefined()
  const input = wrapper!.querySelector<HTMLInputElement>('input[type="checkbox"]')
  await act(() => {
    input!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal-content')
  expect(element).not.toBeNull()
  return element!
}

function drawer(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-drawer-content')
  expect(element).not.toBeNull()
  return element!
}

beforeEach(() => {
  api.listResolutionCandidates.mockResolvedValue({ items: [candidate], nextCursor: null })
  api.mergeResolutionCandidate.mockResolvedValue(mergeResult)
  api.rejectResolutionCandidate.mockResolvedValue({ ok: true })
  api.splitEntity.mockResolvedValue({ operation_public_id: 'op2', affected: [] })
  api.listEntityOperations.mockResolvedValue({ items: [operationSummary] })
  api.getEntityOperation.mockResolvedValue(operationDetail)
  api.revertEntityOperation.mockResolvedValue(revertPartial)
  graphApi.getNode.mockResolvedValue({
    public_id: 'ent1',
    outgoing: [
      {
        public_id: 'rel1',
        type_id: 1,
        type: 'knows',
        subject: 'ent1',
        object: 'ent2',
        properties: {},
        valid_from: '2026-01-01T00:00:00.000Z',
        valid_to: null,
        visibility: 'space',
        status: 'published',
        version: 1,
      },
    ],
    incoming: [],
    evidence: [],
  })
  graphApi.listNodeAliases.mockResolvedValue({
    items: [
      { public_id: 'al1', alias: 'Alicia', source: 'manual', created_at: '2026-12-27T00:00:00.000Z' },
    ],
  })
  graphApi.listEntityFacts.mockResolvedValue({
    items: [{ public_id: 'fact1', predicate: 'city', subject: 'ent1' }],
    nextCursor: null,
  })
  graphApi.listEntityEvents.mockResolvedValue({ items: [], nextCursor: null })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('ResolutionCenterPage', () => {
  it('renders candidate explanation, evidence, LLM reason and degraded layers', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    expect(api.listResolutionCandidates).toHaveBeenCalledWith('s1', { status: 'proposed' })
    expect(container.textContent).toContain('ent1')
    expect(container.textContent).toContain('ent2')
    expect(container.textContent).toContain('same city')
    expect(container.textContent).toContain("property 'note' conflicts")
    expect(container.textContent).toContain('likely the same person')
    expect(container.textContent).toContain('embedding_lookup_unavailable')
  })

  it('renders a side-by-side entity comparison with empty states', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    const text = container.textContent ?? ''
    expect(text).toContain('Alice')
    expect(text).toContain('Alicia')
    expect(text).toContain('Person')
    expect(text).toContain('Paris')
    expect(text).toContain('已发布')
    expect(text).toContain('无别名')
    expect(text).toContain('无属性')
    expect(text).toContain('已合并至')
  })

  it('localizes history enums and formats timestamps', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickTab(container, '操作历史')
    const text = container.textContent ?? ''
    expect(text).toContain('部分撤销')
    expect(text).toContain('冲突')
    expect(text).not.toContain('2026-12-27T00:00:00.000Z')
    expect(text).toContain('2026')
  })

  it('renders persisted revert summaries with snake_case conflict targets', async () => {
    api.getEntityOperation.mockResolvedValue({
      ...operationDetail,
      revert_summary: {
        operation_status: 'partially_reverted',
        restored: [],
        conflicts: [
          {
            target: { target_type: 'relation', target_public_id: 'rel9' },
            diff: { status: { expected: 'merged', actual: 'deprecated' } },
          },
        ],
      },
    })
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickTab(container, '操作历史')
    await clickButton(container, '详情')
    const panel = drawer()
    expect(panel.textContent).toContain('冲突项')
    expect(panel.textContent).toContain('deprecated')
    // Exactly one conflict row for the target; no blank or duplicate targets.
    expect(panel.textContent?.match(/rel9/g)).toHaveLength(1)
  })

  it('keeps split options when one picker load fails', async () => {
    graphApi.getNode.mockRejectedValue(new Error('graph unavailable'))
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickButton(container, '拆分')
    const dialog = modal()
    expect(dialog.textContent).toContain('graph unavailable')
    expect(dialog.textContent).toContain('Alicia')
    expect(dialog.textContent).toContain('city')
    expect(dialog.textContent).not.toContain('rel1')
  })

  it('opens the split modal without a graph id and skips the relation picker', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions')
    await clickButton(container, '拆分')
    const dialog = modal()
    expect(graphApi.getNode).not.toHaveBeenCalled()
    expect(dialog.textContent).toContain('Alicia')
    expect(dialog.textContent).toContain('city')
    expect(dialog.textContent).not.toContain('graph unavailable')
  })

  it('merge requires a reason and navigates the canvas to the canonical node', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickButton(container, '合并')
    const dialog = modal()
    expect(buttonByText(dialog, '确认合并')!.disabled).toBe(true)
    await setTextArea(dialog, 'same person')
    expect(buttonByText(dialog, '确认合并')!.disabled).toBe(false)
    await clickButton(dialog, '确认合并')
    expect(api.mergeResolutionCandidate).toHaveBeenCalledWith('c1', {
      reason: 'same person',
      idempotency_key: expect.any(String),
    })
    const probe = document.body.querySelector('[data-testid="location"]')
    expect(probe?.textContent).toBe('/namespaces/s1/graph/detail?id=g1&node=entKeep')
  })

  it('retries a merge conflict on the same endpoint with a new idempotency key', async () => {
    api.mergeResolutionCandidate
      .mockRejectedValueOnce(new HttpError(409, 'conflict', 'entity version moved'))
      .mockResolvedValue(mergeResult)
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickButton(container, '合并')
    const dialog = modal()
    await setTextArea(dialog, 'same person')
    await clickButton(dialog, '确认合并')
    expect(dialog.textContent).toContain('entity version moved')
    await clickButton(dialog, '重试')
    expect(api.mergeResolutionCandidate).toHaveBeenCalledTimes(2)
    const first = api.mergeResolutionCandidate.mock.calls[0]![1] as { idempotency_key: string }
    const second = api.mergeResolutionCandidate.mock.calls[1]![1] as { idempotency_key: string }
    expect(first.idempotency_key).not.toBe(second.idempotency_key)
  })

  it('reject requires a reason and calls the reject endpoint', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickButton(container, '拒绝')
    const dialog = modal()
    expect(buttonByText(dialog, '确认拒绝')!.disabled).toBe(true)
    await setTextArea(dialog, 'different people')
    await clickButton(dialog, '确认拒绝')
    expect(api.rejectResolutionCandidate).toHaveBeenCalledWith('c1', 'different people')
  })

  it('split requires name and reason and migrates the selected objects', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickButton(container, '拆分')
    const dialog = modal()
    expect(graphApi.getNode).toHaveBeenCalledWith('g1', 'ent1')
    expect(graphApi.listNodeAliases).toHaveBeenCalledWith('ent1')
    expect(graphApi.listEntityFacts).toHaveBeenCalledWith('s1', 'ent1')
    expect(graphApi.listEntityEvents).toHaveBeenCalledWith('s1', 'ent1')
    expect(buttonByText(dialog, '确认拆分')!.disabled).toBe(true)
    await setInput(dialog, 'input[placeholder="新实体名称"]', 'Alice Smith')
    await setTextArea(dialog, 'not the same person')
    expect(buttonByText(dialog, '确认拆分')!.disabled).toBe(false)
    await checkByLabel(dialog, 'rel1')
    await checkByLabel(dialog, 'Alicia')
    await checkByLabel(dialog, 'city')
    await clickButton(dialog, '确认拆分')
    expect(api.splitEntity).toHaveBeenCalledWith('ent1', {
      reason: 'not the same person',
      splits: [
        { name: 'Alice Smith', relations: ['rel1'], aliases: ['al1'], facts: ['fact1'] },
      ],
      idempotency_key: expect.any(String),
    })
  })

  it('history detail renders field diffs and conflicts, revert retries with a new key', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1')
    await clickTab(container, '操作历史')
    expect(api.listEntityOperations).toHaveBeenCalledWith('s1', {})
    await clickButton(container, '详情')
    expect(api.getEntityOperation).toHaveBeenCalledWith('op1')
    const panel = drawer()
    expect(panel.textContent).toContain('subjectPublicId')
    expect(panel.textContent).toContain('ent1')
    expect(panel.textContent).toContain('ent2')
    expect(panel.textContent).toContain('external edit')
    expect(panel.textContent).toContain('改指向')

    await clickButton(panel, '撤销')
    const dialog = modal()
    await setTextArea(dialog, 'mistake')
    await clickButton(dialog, '确认撤销')
    expect(api.revertEntityOperation).toHaveBeenCalledWith('op1', {
      reason: 'mistake',
      idempotency_key: expect.any(String),
    })
    // Partial revert surfaces conflicts and offers a retry with a fresh key.
    expect(panel.textContent).toContain('external edit')
    await clickButton(panel, '重试')
    expect(api.revertEntityOperation).toHaveBeenCalledTimes(2)
    const first = api.revertEntityOperation.mock.calls[0]![1] as { idempotency_key: string }
    const second = api.revertEntityOperation.mock.calls[1]![1] as { idempotency_key: string }
    expect(first.idempotency_key).not.toBe(second.idempotency_key)
  })

  it('pre-filters history by the entity query parameter', async () => {
    const container = await renderPage('/namespaces/s1/graph/resolutions?id=g1&entity=ent1')
    expect(api.listEntityOperations).toHaveBeenCalledWith('s1', { entity_id: 'ent1' })
    expect(container.textContent).toContain('op1')
  })
})
