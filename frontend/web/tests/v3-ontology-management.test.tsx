import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { OntologyManagementPage } from '../src/v3/pages/OntologyManagementPage'
import { OntologyDetailPage } from '../src/v3/pages/OntologyDetailPage'
import { initTestI18n } from './i18n'

type RouteStub = {
  method: string
  match: (url: string) => boolean
  body?: unknown
  status?: number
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

const listBody = {
  items: [
    {
      public_id: 'ontP', layer: 'platform', name: '平台基础', version: 1, status: 'published',
      family_public_id: 'famP', parent_family_public_id: null, class_count: 2, relation_count: 1,
    },
    {
      public_id: 'ontI', layer: 'industry', name: '金融行业', version: 1, status: 'published',
      family_public_id: 'famI', parent_family_public_id: 'famP', class_count: 3, relation_count: 1,
    },
    {
      public_id: 'ontC', layer: 'customer', name: '客户草稿', version: 2, status: 'draft',
      family_public_id: 'famC', parent_family_public_id: 'famI', class_count: 1, relation_count: 0,
    },
  ],
}

const platformSource = { layer: 'platform', version: 1, ontology_public_id: 'ontP', family_public_id: 'famP' }
const localSource = { layer: 'customer', version: 2, ontology_public_id: 'ontC', family_public_id: 'famC' }

function detailBody(overrides: Record<string, unknown> = {}) {
  return {
    public_id: 'ontC', layer: 'customer', name: '客户草稿', description: '', version: 2,
    status: 'draft', published_at: null,
    family: { public_id: 'famC', layer: 'customer', name: '客户家族', description: '' },
    parent_family: { public_id: 'famI', layer: 'industry', name: '金融行业', description: '' },
    version_chain: [
      { public_id: 'ontC1', version: 1, status: 'archived' },
      { public_id: 'ontC', version: 2, status: 'draft' },
    ],
    classes: [
      {
        id: 1, key: 'person', name: 'Person', description: '', parent_id: null, parent_key: null,
        deprecated: false, inherited: true, source: platformSource,
        properties: [
          { id: 11, key: 'name', name: 'name', type: 'string', required: true, enum_values: null, is_identifier: false },
        ],
      },
      {
        id: 2, key: 'project', name: 'Project', description: '', parent_id: null, parent_key: null,
        deprecated: false, inherited: false, source: localSource, properties: [],
      },
    ],
    relations: [],
    rules: [],
    ...overrides,
  }
}

const roots: Array<ReturnType<typeof createRoot>> = []

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function flush() {
  for (let index = 0; index < 8; index += 1) {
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

async function renderAt(path: string, element: ReturnType<typeof createElement>) {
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
        createElement(App, null, element),
      ),
    )
  })
  await flush()
  return container
}

function renderList() {
  return renderAt(
    '/admin/ontologies',
    createElement(
      Routes,
      null,
      createElement(Route, { path: '/admin/ontologies', element: createElement(OntologyManagementPage) }),
      createElement(Route, { path: '/admin/ontologies/:id', element: createElement(OntologyDetailPage) }),
    ),
  )
}

function renderDetail(id = 'ontC') {
  return renderAt(
    `/admin/ontologies/${id}`,
    createElement(
      Routes,
      null,
      createElement(Route, { path: '/admin/ontologies/:id', element: createElement(OntologyDetailPage) }),
    ),
  )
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
  const element = document.body.querySelector<HTMLElement>('.ant-modal')
  expect(element).not.toBeNull()
  return element!
}

async function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  await act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

function rowByText(container: HTMLElement, text: string): HTMLTableRowElement {
  const row = Array.from(container.querySelectorAll('tr')).find(
    (item) => item.textContent?.includes(text),
  )
  expect(row).toBeDefined()
  return row as HTMLTableRowElement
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

describe('OntologyManagementPage', () => {
  it('lists versions and creates a customer draft through the modal', async () => {
    const calls = stubFetch([
      { method: 'GET', match: (url) => url.startsWith('/v3/ontologies?') || url === '/v3/ontologies', body: listBody },
      { method: 'POST', match: (url) => url === '/v3/ontologies', body: detailBody() },
    ])
    const container = await renderList()
    expect(container.textContent).toContain('平台基础')
    expect(container.textContent).toContain('客户草稿')

    await click(buttonByText(container, '新建本体')!)
    const nameInput = modal().querySelector<HTMLInputElement>('input#name')
    expect(nameInput).not.toBeNull()
    await setInputValue(nameInput!, '零售本体')
    await click(buttonByText(modal(), '确定')!)

    const post = calls.find((call) => call.init.method === 'POST')
    expect(post?.url).toBe('/v3/ontologies')
    expect(JSON.parse(String(post?.init.body))).toMatchObject({ name: '零售本体' })
    // The list reloads after a successful create.
    expect(calls.filter((call) => call.init.method === undefined || call.init.method === 'GET').length)
      .toBeGreaterThanOrEqual(2)
  })

  it('filters by layer and includes archived on demand', async () => {
    const calls = stubFetch([
      { method: 'GET', match: (url) => url.startsWith('/v3/ontologies'), body: listBody },
    ])
    const container = await renderList()
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(checkbox).not.toBeNull()
    await click(checkbox!)
    expect(calls.some((call) => call.url.includes('include_archived=true'))).toBe(true)
  })

  it('family view groups versions by family with parent and a version chain', async () => {
    const familyListBody = {
      items: [
        { public_id: 'ontC1', layer: 'customer', name: '客户本体', version: 1, status: 'archived', family_public_id: 'famC', parent_family_public_id: 'famI', class_count: 1, relation_count: 0 },
        { public_id: 'ontC', layer: 'customer', name: '客户本体', version: 2, status: 'draft', family_public_id: 'famC', parent_family_public_id: 'famI', class_count: 2, relation_count: 1 },
        { public_id: 'ontI', layer: 'industry', name: '金融行业', version: 1, status: 'published', family_public_id: 'famI', parent_family_public_id: 'famP', class_count: 3, relation_count: 1 },
      ],
    }
    stubFetch([
      { method: 'GET', match: (url) => url.startsWith('/v3/ontologies'), body: familyListBody },
    ])
    const container = await renderList()
    const segment = Array.from(container.querySelectorAll('.ant-segmented-item')).find(
      (item) => item.textContent?.includes('家族视图'),
    )
    expect(segment).toBeDefined()
    await click(segment!)
    expect(container.textContent).toContain('父家族')
    expect(container.textContent).toContain('版本数')
    // famC groups two versions; its parent family is famI.
    const familyRow = rowByText(container, '客户本体')
    expect(familyRow.textContent).toContain('famI')
    expect(familyRow.textContent).toContain('2')
    // Expanding the family reveals the version chain (v1 archived, v2 draft).
    const expandIcon = familyRow.querySelector<HTMLElement>('.ant-table-row-expand-icon')
    expect(expandIcon).not.toBeNull()
    await click(expandIcon!)
    expect(container.textContent).toContain('已归档')
    const chainLink = Array.from(container.querySelectorAll('a')).find(
      (link) => link.getAttribute('href')?.includes('/admin/ontologies/ontC1'),
    )
    expect(chainLink).toBeDefined()
  })
})

describe('OntologyDetailPage', () => {
  it('inherited rows are read-only; local draft rows expose edit/delete', async () => {
    stubFetch([
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
    ])
    const container = await renderDetail()
    expect(container.textContent).toContain('客户草稿')
    const inheritedRow = rowByText(container, 'person')
    expect(buttonByText(inheritedRow, '编辑')).toBeUndefined()
    expect(buttonByText(inheritedRow, '删除')).toBeUndefined()
    const localRow = rowByText(container, 'project')
    expect(buttonByText(localRow, '编辑')).toBeDefined()
    expect(buttonByText(localRow, '删除')).toBeDefined()
    expect(buttonByText(container, '新建类')).toBeDefined()
    expect(buttonByText(container, '发布')).toBeDefined()
  })

  it('renders the class list as a parent_key tree with depth markers', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/ontologies/ontC',
        body: detailBody({
          classes: [
            { id: 1, key: 'person', name: 'Person', description: '', parent_id: null, parent_key: null, deprecated: false, inherited: true, source: platformSource, properties: [] },
            { id: 3, key: 'employee', name: 'Employee', description: '', parent_id: 1, parent_key: 'person', deprecated: false, inherited: false, source: localSource, properties: [] },
            { id: 2, key: 'project', name: 'Project', description: '', parent_id: null, parent_key: null, deprecated: false, inherited: false, source: localSource, properties: [] },
          ],
        }),
      },
    ])
    const container = await renderDetail()
    // DFS order: person (root) -> employee (child, depth 1) -> project (root).
    const depthOne = container.querySelector<HTMLElement>('[data-depth="1"]')
    expect(depthOne).not.toBeNull()
    expect(depthOne!.textContent).toContain('employee')
    expect(depthOne!.textContent).toContain('└')
    const roots = Array.from(container.querySelectorAll('[data-depth="0"]')).map(
      (item) => item.textContent,
    )
    expect(roots.some((text) => text?.includes('person'))).toBe(true)
    expect(roots.some((text) => text?.includes('project'))).toBe(true)
    // The child row still exposes its parent key.
    expect(rowByText(container, 'employee').textContent).toContain('person')
  })

  it('platform versions are read-only but can be cloned', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/ontologies/ontP',
        body: detailBody({
          public_id: 'ontP', layer: 'platform', name: '平台基础', status: 'published',
          published_at: '2026-01-01T00:00:00.000Z',
          family: { public_id: 'famP', layer: 'platform', name: '平台家族', description: '' },
          parent_family: null,
        }),
      },
      { method: 'POST', match: (url) => url === '/v3/ontologies/ontP/drafts', body: detailBody() },
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
    ])
    const container = await renderDetail('ontP')
    expect(buttonByText(container, '新建类')).toBeUndefined()
    expect(buttonByText(container, '发布')).toBeUndefined()
    const localRow = rowByText(container, 'project')
    expect(buttonByText(localRow, '编辑')).toBeUndefined()
    await click(buttonByText(container, '克隆草稿')!)
    // Cloning navigates to the new draft detail.
    expect(container.textContent).toContain('客户草稿')
  })

  it('rule editor validates the DSL JSON client-side before posting', async () => {
    const calls = stubFetch([
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
      { method: 'POST', match: (url) => url === '/v3/ontologies/ontC/rules', body: { id: 50 } },
    ])
    const container = await renderDetail()
    const rulesTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (tab) => tab.textContent?.includes('规则'),
    )
    expect(rulesTab).toBeDefined()
    await click(rulesTab!)
    await click(buttonByText(container, '新建规则')!)
    const textarea = modal().querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()

    await setInputValue(textarea!, '{ bad json')
    await click(buttonByText(modal(), '确定')!)
    expect(modal().textContent).toContain('JSON')
    expect(calls.some((call) => call.url.endsWith('/rules'))).toBe(false)

    const rule = {
      schema_version: 1, kind: 'property_comparison', class_key: 'project',
      property_key: 'title', op: 'ne', value: '',
    }
    await setInputValue(textarea!, JSON.stringify(rule))
    await click(buttonByText(modal(), '确定')!)
    const post = calls.find((call) => call.url.endsWith('/rules'))
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init.body)).rule).toEqual(rule)
  })

  it('validate renders errors, warnings and the wire-shape impact report', async () => {
    const calls = stubFetch([
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
      {
        method: 'POST',
        match: (url) => url === '/v3/ontologies/ontC/validate',
        body: {
          valid: false,
          errors: [{ code: 'rule_ref', message: '规则引用了不存在的属性', path: 'rules[0].property_key' }],
          warnings: [{ code: 'deprecated_used', message: '弃用类仍被引用', path: 'classes[1]' }],
          impact: {
            blocked: true,
            blockers: [{ kind: 'removed_class', key: 'bank', count: 2, sample: ['ent1', 'ent2'] }],
            affected: {
              entity_count: 5, relation_count: 2, fact_count: 1, event_count: 0,
              samples: { entities: ['ent1'], relations: [], facts: [], events: [] },
            },
          },
        },
      },
    ])
    const container = await renderDetail()
    await click(buttonByText(container, '校验')!)
    expect(calls.some((call) => call.url === '/v3/ontologies/ontC/validate' && call.init.method === 'POST')).toBe(true)
    const alert = container.querySelector('.ant-alert-error')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toContain('rules[0].property_key')
    expect(alert!.textContent).toContain('规则引用了不存在的属性')
    expect(alert!.textContent).toContain('classes[1]')
    expect(alert!.textContent).toContain('弃用类仍被引用')
    // ImpactSummary reads the wire snake_case counts.
    expect(alert!.textContent).toContain('受影响实体')
    expect(alert!.textContent).toContain('5')
    expect(alert!.textContent).toContain('bank')
    expect(alert!.textContent).toContain('ent1, ent2')
  })

  it('metadata edit saves through PATCH and reloads', async () => {
    const calls = stubFetch([
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
      { method: 'PATCH', match: (url) => url === '/v3/ontologies/ontC', body: detailBody({ name: '改名草稿' }) },
    ])
    const container = await renderDetail()
    await click(buttonByText(container, '编辑信息')!)
    const nameInput = modal().querySelector<HTMLInputElement>('input')
    expect(nameInput).not.toBeNull()
    await setInputValue(nameInput!, '改名草稿')
    await click(buttonByText(modal(), '确定')!)
    const patch = calls.find((call) => call.init.method === 'PATCH')
    expect(patch?.url).toBe('/v3/ontologies/ontC')
    expect(JSON.parse(String(patch?.init.body))).toMatchObject({ name: '改名草稿' })
    expect(calls.filter((call) => call.url === '/v3/ontologies/ontC' && (call.init.method ?? 'GET') === 'GET').length)
      .toBeGreaterThanOrEqual(2)
  })

  it('local class edit saves through PATCH with numeric row id', async () => {
    const calls = stubFetch([
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
      { method: 'PATCH', match: (url) => url === '/v3/ontologies/ontC/classes/2', body: {} },
    ])
    const container = await renderDetail()
    await click(buttonByText(rowByText(container, 'project'), '编辑')!)
    const nameInput = modal().querySelector<HTMLInputElement>('input')
    expect(nameInput).not.toBeNull()
    await setInputValue(nameInput!, 'ProjectX')
    await click(buttonByText(modal(), '确定')!)
    const patch = calls.find((call) => call.init.method === 'PATCH')
    expect(patch?.url).toBe('/v3/ontologies/ontC/classes/2')
    expect(JSON.parse(String(patch?.init.body))).toMatchObject({ name: 'ProjectX', properties: [] })
    expect(calls.filter((call) => call.url === '/v3/ontologies/ontC' && (call.init.method ?? 'GET') === 'GET').length)
      .toBeGreaterThanOrEqual(2)
  })

  it('publish confirm surfaces 409 breaking-change blockers from error details', async () => {
    const impact = {
      blocked: true,
      blockers: [{ kind: 'removed_class', key: 'bank', count: 1, sample: ['ent1'] }],
      affected: {
        entityCount: 1, relationCount: 0, factCount: 0, eventCount: 0,
        samples: { entities: ['ent1'], relations: [], facts: [], events: [] },
      },
    }
    stubFetch([
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
      {
        method: 'POST',
        match: (url) => url === '/v3/ontologies/ontC/publish',
        status: 409,
        body: { code: 'ontology_breaking_change', message: '发布被阻止', details: { impact } },
      },
    ])
    const container = await renderDetail()
    await click(buttonByText(container, '发布')!)
    await click(buttonByText(modal(), '确定')!)
    const alert = container.querySelector('.ant-alert-error')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toContain('bank')
    expect(alert!.textContent).toContain('ent1')
  })

  it('delete draft asks for confirmation before DELETE', async () => {
    const calls = stubFetch([
      { method: 'GET', match: (url) => url === '/v3/ontologies/ontC', body: detailBody() },
      { method: 'DELETE', match: (url) => url === '/v3/ontologies/ontC', status: 204 },
      { method: 'GET', match: (url) => url.startsWith('/v3/ontologies?') || url === '/v3/ontologies', body: listBody },
    ])
    const container = await renderDetail()
    await click(buttonByText(container, '删除')!)
    expect(calls.some((call) => call.init.method === 'DELETE')).toBe(false)
    await click(buttonByText(modal(), '确定')!)
    expect(calls.some((call) => call.init.method === 'DELETE' && call.url === '/v3/ontologies/ontC')).toBe(true)
  })
})
