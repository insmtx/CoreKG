import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CandidateDetailDto } from '@corekg/contracts'

const HASH = 'a'.repeat(64)

function candidate(overrides: Partial<CandidateDetailDto> & { public_id: string }): CandidateDetailDto {
  return {
    namespace_id: 1,
    run_id: 'run1',
    target_type: 'entity',
    payload: { class: 'Person', name: 'Alice' },
    confidence: 0.8,
    status: 'proposed',
    version: 1,
    validation_errors: [],
    edited_by: null,
    edited_at: null,
    effective_ontology_version_id: 'eov1',
    evidence_spans: [],
    evidence: [],
    evidence_count: 0,
    publications: [],
    ...overrides,
  }
}

const h = vi.hoisted(() => ({
  listReviews: vi.fn(),
  getCandidate: vi.fn(),
  approveReview: vi.fn(),
  rejectReview: vi.fn(),
  batchPublish: vi.fn(),
  listGraphDocuments: vi.fn(),
  listExtractions: vi.fn(),
  getExtraction: vi.fn(),
  retryExtraction: vi.fn(),
  triggerExtraction: vi.fn(),
  uploadGraphDocument: vi.fn(),
  listExtractionCandidates: vi.fn(),
  editCandidate: vi.fn(),
  getGraph: vi.fn(),
  listPublishRecords: vi.fn(),
  getPublishRecord: vi.fn(),
  restorePublishRecord: vi.fn(),
}))

vi.mock('../src/api/v3/domains/graph', () => h)

import { ReviewPanel } from '../src/v3/pages/graph/ReviewPanel'
import { HttpError } from '../src/api/v3/client'
import { initTestI18n } from './i18n'

const c1 = candidate({
  public_id: 'c1',
  target_type: 'entity',
  payload: { class: 'Person', name: 'Alice' },
  evidence: [{ public_id: 'ev1', content: 'Alice works at Acme', page: 2, document_id: 'doc1' }],
  evidence_count: 1,
  evidence_spans: [
    { document_version_id: 'dv1', passage_public_id: 'p1', passage_content_hash: HASH, quote: 'Acme', start_offset: 15, end_offset: 19 },
  ],
  publications: [
    { target_type: 'entity', target_public_id: 'ent1', link_kind: 'created', publish_record_public_id: 'pr1', created_at: '2026-01-01T00:00:00.000Z' },
  ],
})
const c2 = candidate({
  public_id: 'c2',
  target_type: 'relation',
  payload: { type: 'EMPLOYED_BY', type_id: 10, subject_name: 'Alice', object_name: 'Acme' },
  confidence: 0.7,
})
const byId: Record<string, CandidateDetailDto> = { c1, c2 }

const runSnapshot = {
  schema_version: 1,
  document_version_id: 'dv1',
  document_content_hash: 'dochash',
  passage_set_hash: 'passhash',
  effective_ontology_version_id: 'eov1',
  effective_ontology_content_hash: 'eovhash',
  model_profile_id: 'mp1',
  model: 'gpt-x',
  model_version: '2026-01',
  provider_id: 'prov1',
  provider_name: 'OpenAI',
  provider_type: 'openai',
  prompt_version: 'v3',
  prompt_template_hash: 'tplhash',
  rendered_prompt_hash: 'renderhash',
  parameters: { temperature: 0.2, max_tokens: 4096, max_batch_tokens: 8192, max_input_chars: 12000 },
  output_schema_version: 1,
  pipeline_version: 'pipe-1',
}
const run = {
  public_id: 'run1',
  namespace_id: 1,
  status: 'failed',
  block_total: 2,
  block_done: 1,
  failed_blocks: [1],
  failures: [{ block_index: 1 }],
  error: 'model timeout',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  document_id: 'doc1',
  document_version_id: 'dv1',
  document_title: 'Annual report',
  prompt_version: 'v3',
  model_profile_id: 'mp1',
  effective_ontology_version_id: 'eov1',
  max_input_chars: 12000,
  retry_count: 0,
  run_snapshot: runSnapshot,
  output_snapshot_ref: null,
  blocks: [
    { block_index: 0, input_hash: 'h0', passage_count: 3, status: 'succeeded', attempt: 1, error: '', output_content_hash: 'oh0' },
    { block_index: 1, input_hash: 'h1', passage_count: 2, status: 'failed', attempt: 1, error: 'timeout', output_content_hash: null },
  ],
}

const record = {
  public_id: 'pr1',
  target_type: 'entity',
  target_public_id: 'ent1',
  version: 2,
  action: 'update',
  changed_by: 'user1',
  reason: 'rename',
  created_at: '2026-01-02T00:00:00.000Z',
  effective_ontology_version_id: 'eov1',
  actor_type: 'user',
  auto: false,
  policy_hash: null,
  restored_from: null,
}
const recordDetail = {
  ...record,
  snapshot_before: null,
  snapshot_after: null,
  diff: [{ field: 'name', before: 'Alice', after: 'Alicia' }],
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

const roots: Array<ReturnType<typeof createRoot>> = []

async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function renderPanel(props: Partial<Parameters<typeof ReviewPanel>[0]> = {}) {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        App,
        null,
        createElement(ReviewPanel, {
          graphId: 'g1',
          namespaceId: 's1',
          edges: [{ edge_id: 10, name: 'EMPLOYED_BY', source_tag_id: null, target_tag_id: null }],
          active: true,
          ...props,
        }),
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

async function key(k: string) {
  await act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k }))
  })
  await flush()
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  const target = text.replace(/\s+/g, '')
  return Array.from(root.querySelectorAll('button')).find(
    (button) => button.textContent?.replace(/\s+/g, '') === target,
  )
}

function linkByText(root: ParentNode, text: string): HTMLAnchorElement | undefined {
  return Array.from(root.querySelectorAll('a')).find(
    (item) => item.textContent?.replace(/\s+/g, '') === text,
  )
}

function rowByText(container: ParentNode, text: string): HTMLTableRowElement {
  const row = Array.from(container.querySelectorAll('tr')).find(
    (item) => item.textContent?.includes(text),
  )
  expect(row).toBeDefined()
  return row as HTMLTableRowElement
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

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  h.listReviews.mockResolvedValue({ items: [c1, c2], next_cursor: null })
  h.getCandidate.mockImplementation(async (id: string) => byId[id])
  h.approveReview.mockResolvedValue({ decision: 'published', target_public_id: 'ent1', reason: '' })
  h.rejectReview.mockResolvedValue({ decision: 'rejected' })
  h.batchPublish.mockResolvedValue({ items: [] })
  h.listGraphDocuments.mockResolvedValue({ items: [] })
  h.listExtractions.mockResolvedValue({ items: [run], next_cursor: null })
  h.getExtraction.mockResolvedValue(run)
  h.retryExtraction.mockResolvedValue(run)
  h.triggerExtraction.mockResolvedValue({ items: [] })
  h.uploadGraphDocument.mockResolvedValue({ document: { title: 'doc' }, parse_status: 'parsed' })
  h.listExtractionCandidates.mockResolvedValue({ items: [], next_cursor: null })
  h.editCandidate.mockResolvedValue(c1)
  h.getGraph.mockResolvedValue({ public_id: 'g1', prevent_self_review: false })
  h.listPublishRecords.mockResolvedValue({ items: [record], next_cursor: null })
  h.getPublishRecord.mockResolvedValue(recordDetail)
  h.restorePublishRecord.mockResolvedValue({ publish_record: record, target_type: 'entity', target_public_id: 'ent1', version: 3 })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('ReviewPanel', () => {
  it('renders the queue with default filters, evidence highlight and J/A/R shortcuts', async () => {
    const container = await renderPanel()
    expect(h.listReviews).toHaveBeenCalledWith('g1', { status: 'proposed', limit: 100 })
    expect(container.textContent).toContain('Alice')
    expect(container.textContent).toContain('Alice → EMPLOYED_BY → Acme')
    const filters = JSON.parse(container.querySelector('[data-review-filters]')!.getAttribute('data-review-filters')!)
    expect(filters).toMatchObject({ status: 'proposed', limit: 100 })

    // Active candidate detail highlights the quoted span by Code Point offsets.
    expect(h.getCandidate).toHaveBeenCalledWith('c1')
    const mark = container.querySelector('mark')
    expect(mark?.textContent).toBe('Acme')
    expect(container.textContent).toContain('[15, 19)')
    expect(container.textContent).toContain('ent1')

    await key('j')
    await key('a')
    expect(h.approveReview).toHaveBeenCalledWith('c2', 'approved in review panel')
    await key('k')
    await key('r')
    expect(h.rejectReview).toHaveBeenCalledWith('c1', 'rejected in review panel')
  })

  it('highlights evidence using Code Point offsets with astral characters', async () => {
    const astral = candidate({
      public_id: 'cA',
      evidence: [{ public_id: 'evA', content: '🎉Acme', page: null, document_id: null }],
      evidence_count: 1,
      evidence_spans: [
        { document_version_id: 'dv1', passage_public_id: 'p1', passage_content_hash: HASH, quote: 'Acme', start_offset: 1, end_offset: 5 },
      ],
    })
    h.listReviews.mockResolvedValue({ items: [astral], next_cursor: null })
    h.getCandidate.mockResolvedValue(astral)
    const container = await renderPanel()
    expect(container.querySelector('mark')?.textContent).toBe('Acme')
    expect(container.textContent).toContain('[1, 5)')
    expect(container.textContent).toContain('页码未知')
  })

  it('warns when self-review is disabled and maps a 403 self_review_forbidden', async () => {
    h.getGraph.mockResolvedValue({ public_id: 'g1', prevent_self_review: true })
    h.approveReview.mockRejectedValue(new HttpError(403, 'self_review_forbidden', 'self_review_forbidden'))
    const container = await renderPanel()
    expect(container.textContent).toContain('该图谱已开启禁止自审')
    await key('a')
    expect(document.body.textContent).toContain('禁止自审：不能审核自己触发的抽取候选')
  })

  it('edits a candidate payload with its version and surfaces 422 validation errors', async () => {
    const container = await renderPanel()
    await click(linkByText(rowByText(container, 'Alice'), '编辑')!)
    expect(modal().textContent).toContain('编辑候选')
    const nameInput = Array.from(modal().querySelectorAll('input')).find(
      (input) => input.getAttribute('aria-label') === '名称',
    )!
    await setInputValue(nameInput, 'Alicia')
    await click(buttonByText(modal(), '保存')!)
    expect(h.editCandidate).toHaveBeenCalledWith('c1', expect.objectContaining({
      version: 1,
      payload: expect.objectContaining({ name: 'Alicia', class: 'Person' }),
    }))

    // A 422 keeps the modal open and lists the wire validation errors.
    h.editCandidate.mockRejectedValue(new HttpError(422, 'candidate_validation_failed', 'invalid', {
      errors: [{ code: 'ontology_rule_violation', field: 'name', message: 'too short', rule_kind: 'min_length' }],
    }))
    await click(linkByText(rowByText(container, 'Alice'), '编辑')!)
    await click(buttonByText(modal(), '保存')!)
    expect(modal().textContent).toContain('校验错误')
    expect(modal().textContent).toContain('ontology_rule_violation')
  })

  it('reloads the candidate on a 409 version conflict', async () => {
    h.editCandidate.mockRejectedValue(new HttpError(409, 'candidate_version_conflict', 'conflict'))
    const container = await renderPanel()
    await click(linkByText(rowByText(container, 'Alice'), '编辑')!)
    await click(buttonByText(modal(), '保存')!)
    expect(document.body.textContent).toContain('版本冲突')
    expect(h.getCandidate).toHaveBeenCalled()
  })

  it('drops the stale class_id when the entity class text is edited (I1)', async () => {
    const withId = candidate({
      public_id: 'cE',
      target_type: 'entity',
      payload: { class: 'Person', class_id: 5, name: 'Alice' },
    })
    h.listReviews.mockResolvedValue({ items: [withId], next_cursor: null })
    h.getCandidate.mockResolvedValue(withId)
    const container = await renderPanel()
    await click(linkByText(rowByText(container, 'Alice'), '编辑')!)
    const classInput = Array.from(modal().querySelectorAll('input')).find(
      (input) => input.getAttribute('aria-label') === '类',
    )!
    await setInputValue(classInput, 'Organization')
    await click(buttonByText(modal(), '保存')!)
    const payload = h.editCandidate.mock.calls[0]![1].payload
    expect(payload.class).toBe('Organization')
    expect(payload.name).toBe('Alice')
    expect(payload).not.toHaveProperty('class_id')
  })

  it('keeps the resolved class_id when only the entity name is edited (I1)', async () => {
    const withId = candidate({
      public_id: 'cE',
      target_type: 'entity',
      payload: { class: 'Person', class_id: 5, name: 'Alice' },
    })
    h.listReviews.mockResolvedValue({ items: [withId], next_cursor: null })
    h.getCandidate.mockResolvedValue(withId)
    const container = await renderPanel()
    await click(linkByText(rowByText(container, 'Alice'), '编辑')!)
    const nameInput = Array.from(modal().querySelectorAll('input')).find(
      (input) => input.getAttribute('aria-label') === '名称',
    )!
    await setInputValue(nameInput, 'Alicia')
    await click(buttonByText(modal(), '保存')!)
    const payload = h.editCandidate.mock.calls[0]![1].payload
    expect(payload.name).toBe('Alicia')
    expect(payload.class).toBe('Person')
    expect(payload.class_id).toBe(5)
  })

  it('drops stale type/subject ids but keeps the unchanged object id on relation edit (I1)', async () => {
    const rel = candidate({
      public_id: 'cR',
      target_type: 'relation',
      payload: {
        type: 'EMPLOYED_BY', type_id: 10,
        subject_name: 'Alice', subject_tag_id: 21,
        object_name: 'Acme', object_tag_id: 22,
      },
    })
    h.listReviews.mockResolvedValue({ items: [rel], next_cursor: null })
    h.getCandidate.mockResolvedValue(rel)
    const container = await renderPanel()
    await click(linkByText(rowByText(container, 'Alice'), '编辑')!)
    const inputs = Array.from(modal().querySelectorAll('input'))
    const typeInput = inputs.find((input) => input.getAttribute('aria-label') === '关系类型')!
    const subjectInput = inputs.find((input) => input.getAttribute('aria-label') === '主体名称')!
    await setInputValue(typeInput, 'WORKS_FOR')
    await setInputValue(subjectInput, 'Bob')
    await click(buttonByText(modal(), '保存')!)
    const payload = h.editCandidate.mock.calls[0]![1].payload
    expect(payload.type).toBe('WORKS_FOR')
    expect(payload.subject_name).toBe('Bob')
    expect(payload).not.toHaveProperty('type_id')
    expect(payload).not.toHaveProperty('subject_tag_id')
    // object_name was not edited, so its resolved id is preserved.
    expect(payload.object_name).toBe('Acme')
    expect(payload.object_tag_id).toBe(22)
  })

  it('hides confidence filters in run mode and omits them from data-review-filters (M1)', async () => {
    const container = await renderPanel()
    const minInput = container.querySelector<HTMLInputElement>('input[placeholder="最低置信度"]')
    expect(minInput).not.toBeNull()
    await setInputValue(minInput!, '0.5')
    let filters = JSON.parse(container.querySelector('[data-review-filters]')!.getAttribute('data-review-filters')!)
    expect(filters.min_confidence).toBe(0.5)
    // Switch to run mode: confidence inputs hidden and no longer advertised.
    const runSegment = Array.from(container.querySelectorAll('.ant-segmented-item')).find(
      (item) => item.textContent?.includes('按运行'),
    )
    expect(runSegment).toBeDefined()
    await click(runSegment!)
    expect(container.querySelector('input[placeholder="最低置信度"]')).toBeNull()
    expect(container.querySelector('input[placeholder="最高置信度"]')).toBeNull()
    filters = JSON.parse(container.querySelector('[data-review-filters]')!.getAttribute('data-review-filters')!)
    expect(filters).not.toHaveProperty('min_confidence')
    expect(filters).not.toHaveProperty('max_confidence')
  })

  it('opens run detail with the reproducible snapshot and retries the run', async () => {
    const container = await renderPanel()
    await click(linkByText(rowByText(container, 'Annual report'), '运行详情')!)
    expect(h.getExtraction).toHaveBeenCalledWith('run1')
    expect(container.textContent).toContain('gpt-x')
    expect(container.textContent).toContain('passhash')
    expect(container.textContent).toContain('timeout')
    await click(buttonByText(container, '重试运行')!)
    expect(h.retryExtraction).toHaveBeenCalledWith('run1')
  })

  it('lists publish records, shows the diff and restores through a confirmation', async () => {
    const container = await renderPanel()
    expect(h.listPublishRecords).toHaveBeenCalledWith('g1', { limit: 100 })
    expect(container.textContent).toContain('ent1')
    await click(linkByText(container, '记录详情')!)
    expect(h.getPublishRecord).toHaveBeenCalledWith('pr1')
    expect(container.textContent).toContain('Alicia')
    await click(linkByText(container, '恢复')!)
    expect(modal().textContent).toContain('恢复确认')
    await click(buttonByText(modal(), '恢复')!)
    expect(h.restorePublishRecord).toHaveBeenCalledWith('pr1', {})
  })

  it('batch-publishes the selected candidates', async () => {
    const container = await renderPanel()
    await click(buttonByText(container, '全选')!)
    await click(buttonByText(container, '批量通过（2）')!)
    expect(h.batchPublish).toHaveBeenCalledWith('g1', ['c1', 'c2'])
  })
})
