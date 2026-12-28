import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GraphOntologyPage } from '../src/v3/pages/graph/GraphOntologyPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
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

const industrySource = { layer: 'industry', version: 1, ontology_public_id: 'ontI', family_public_id: 'famI' }
const localSource = { layer: 'customer', version: 1, ontology_public_id: 'ontL', family_public_id: null }

const view = {
  current: {
    eov_public_id: 'eov1',
    content_hash: 'hash-1',
    schema_version: 2,
    created_at: '2026-01-01T00:00:00.000Z',
    members: [{ layer: 'industry', version: 1, ontology_public_id: 'ontI', family_public_id: 'famI' }],
    classes: [
      {
        key: 'bank', name: 'Bank', description: '', parent_key: null,
        deprecated: false, inherited: true, source: industrySource,
        properties: [
          { key: 'name', name: 'name', type: 'string', required: true, enum_values: null, is_identifier: false, source: industrySource },
        ],
      },
      {
        key: 'project', name: 'Project', description: '', parent_key: null,
        deprecated: false, inherited: false, source: localSource, properties: [],
      },
    ],
    relations: [
      {
        key: 'issues', name: 'ISSUES', subject_class_key: 'bank', object_class_key: null,
        match_weight: 1, excludes_matching: false, inherited: true, source: industrySource,
      },
      {
        key: 'funds', name: 'FUNDS', subject_class_key: 'bank', object_class_key: 'project',
        match_weight: 1, excludes_matching: false, inherited: false, source: localSource,
      },
    ],
    rules: [],
  },
  history: [
    { change_kind: 'upgrade', from_eov_public_id: 'eov0', to_eov_public_id: 'eov1', reason: '升级行业层', created_at: '2026-01-02T00:00:00.000Z' },
    { change_kind: 'initial', from_eov_public_id: null, to_eov_public_id: 'eov0', reason: null, created_at: '2026-01-01T00:00:00.000Z' },
  ],
}

const previewAvailable = {
  upgrade_available: true,
  current_hash: 'hash-1',
  candidate_hash: 'hash-2',
  members: [{ layer: 'industry', version: 2, ontology_public_id: 'ontI2' }],
  affected: {
    entity_count: 3, relation_count: 1, fact_count: 0, event_count: 0,
    samples: { entities: ['ent1'], relations: ['rel1'], facts: [], events: [] },
  },
  blockers: [],
  blocked: false,
}

const previewBlocked = {
  ...previewAvailable,
  blocked: true,
  blockers: [{ kind: 'removed_class', key: 'bank', count: 1, sample: ['ent1'] }],
}

const previewNone = { ...previewAvailable, upgrade_available: false, candidate_hash: 'hash-1' }

// Graph-local tags/edges map back to the non-inherited EOV items by name.
const localTags = { version: 1, items: [{ tag_id: 2, tag_name: 'Project', description: '', properties: [] }] }
const localEdges = { version: 1, items: [{ edge_id: 3, name: 'FUNDS', source_tag_id: null, target_tag_id: 2 }] }

function baseRoutes(preview: unknown, acceptStatus = 200, acceptBody: unknown = { eov_public_id: 'eov2', change_kind: 'upgrade' }): RouteStub[] {
  return [
    { method: 'GET', match: (url) => url === '/v3/graphs/g1/ontology-view', body: view },
    { method: 'GET', match: (url) => url === '/v3/graphs/g1/ontology-upgrades', body: preview },
    { method: 'GET', match: (url) => url === '/v3/graphs/g1/tags', body: localTags },
    { method: 'GET', match: (url) => url === '/v3/graphs/g1/edges', body: localEdges },
    { method: 'POST', match: (url) => url === '/v3/graphs/g1/tags', body: { tag_id: 9, tag_name: 'New', description: '', properties: [] } },
    { method: 'PATCH', match: (url) => url === '/v3/graphs/g1/tags/2', body: { tag_id: 2, tag_name: 'Project', description: '', properties: [] } },
    { method: 'DELETE', match: (url) => url === '/v3/graphs/g1/tags/2', status: 204 },
    { method: 'POST', match: (url) => url === '/v3/graphs/g1/edges', body: { edge_id: 9, name: 'NEW', source_tag_id: null, target_tag_id: null } },
    { method: 'PATCH', match: (url) => url === '/v3/graphs/g1/edges/3', body: { edge_id: 3, name: 'FUNDS', source_tag_id: null, target_tag_id: null } },
    { method: 'DELETE', match: (url) => url === '/v3/graphs/g1/edges/3', status: 204 },
    {
      method: 'POST',
      match: (url) => url === '/v3/graphs/g1/ontology-upgrades/accept',
      status: acceptStatus,
      body: acceptBody,
    },
    {
      method: 'POST',
      match: (url) => url === '/v3/graphs/g1/ontology-upgrades/rollback',
      body: { eov_public_id: 'eov0', change_kind: 'rollback' },
    },
  ]
}

function setGraphPlugin(enabled: boolean) {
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
    entries: {
      ns1: {
        items: [item],
        loading: false,
        loaded: true,
        error: null,
        saving: {},
        configSaving: {},
        rowErrors: {},
      },
    },
  })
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

async function renderPage() {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/namespaces/ns1/graph/ontology?id=g1'] },
        createElement(
          App,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/namespaces/:id/graph/ontology',
              element: createElement(GraphOntologyPage),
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

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal')
  expect(element).not.toBeNull()
  return element!
}

function modalPrimary(): HTMLButtonElement {
  const button = document.body.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')
  expect(button).not.toBeNull()
  return button!
}

function linkByText(root: ParentNode, text: string): HTMLAnchorElement {
  const link = Array.from(root.querySelectorAll('a')).find(
    (item) => item.textContent?.replace(/\s+/g, '') === text,
  )
  expect(link).toBeDefined()
  return link as HTMLAnchorElement
}

async function confirmPopconfirm() {
  const button = document.body.querySelector<HTMLButtonElement>('.ant-popconfirm-buttons .ant-btn-primary')
  expect(button).not.toBeNull()
  await click(button!)
}

function rowByText(container: HTMLElement, text: string): HTMLTableRowElement {
  const row = Array.from(container.querySelectorAll('tr')).find(
    (item) => item.textContent?.includes(text),
  )
  expect(row).toBeDefined()
  return row as HTMLTableRowElement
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

beforeAll(async () => {
  await initTestI18n()
  setGraphPlugin(true)
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
  setGraphPlugin(true)
})

describe('GraphOntologyPage', () => {
  it('shows the bound EOV, provenance tags and append-only history', async () => {
    stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    expect(container.textContent).toContain('eov1')
    expect(container.textContent).toContain('hash-1')
    expect(container.textContent).toContain('ontI')
    expect(rowByText(container, 'bank').textContent).toContain('继承')
    expect(rowByText(container, 'project').textContent).toContain('本地')
    expect(container.textContent).toContain('升级行业层')
    expect(container.textContent).toContain('eov0')
    // A convenience link to the edit page remains, but local CRUD lives here.
    const editLink = Array.from(container.querySelectorAll('a')).find(
      (link) => link.getAttribute('href')?.includes('/graph/edit?id=g1'),
    )
    expect(editLink).toBeDefined()
    // Local (non-inherited) items expose edit/delete; inherited ones do not.
    expect(linkByText(rowByText(container, 'project'), '编辑')).toBeDefined()
    expect(rowByText(container, 'bank').textContent).not.toContain('编辑')
  })

  it('creates a local tag and reloads view, preview and lists', async () => {
    const calls = stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    await click(buttonByText(container, '新建类型')!)
    expect(modal().textContent).toContain('新建实体类型')
    await setInputValue(modal().querySelector<HTMLInputElement>('input')!, 'Person')
    await click(modalPrimary())
    const post = calls.find((call) => call.init.method === 'POST' && call.url === '/v3/graphs/g1/tags')
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init.body))).toMatchObject({ name: 'Person' })
    // Every local edit reloads the EOV view, upgrade preview and both lists.
    expect(calls.filter((call) => call.url.endsWith('/ontology-view')).length).toBeGreaterThanOrEqual(2)
    expect(calls.filter((call) => call.url.endsWith('/ontology-upgrades')).length).toBeGreaterThanOrEqual(2)
    expect(calls.filter((call) => call.url === '/v3/graphs/g1/tags').length).toBeGreaterThanOrEqual(2)
    expect(calls.filter((call) => call.url === '/v3/graphs/g1/edges').length).toBeGreaterThanOrEqual(2)
  })

  it('deletes a local tag through a confirmed popconfirm', async () => {
    const calls = stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    await click(linkByText(rowByText(container, 'project'), '删除'))
    await confirmPopconfirm()
    expect(calls.some((call) => call.init.method === 'DELETE' && call.url === '/v3/graphs/g1/tags/2')).toBe(true)
    expect(calls.filter((call) => call.url.endsWith('/ontology-view')).length).toBeGreaterThanOrEqual(2)
  })

  it('creates a local edge and reloads the lists', async () => {
    const calls = stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    await click(buttonByText(container, '新建关系类型')!)
    expect(modal().textContent).toContain('新建关系类型')
    await setInputValue(modal().querySelector<HTMLInputElement>('input')!, 'OWNS')
    await click(modalPrimary())
    const post = calls.find((call) => call.init.method === 'POST' && call.url === '/v3/graphs/g1/edges')
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init.body))).toMatchObject({ name: 'OWNS' })
    expect(calls.filter((call) => call.url === '/v3/graphs/g1/edges').length).toBeGreaterThanOrEqual(2)
  })

  it('deletes a local edge through a confirmed popconfirm', async () => {
    const calls = stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    await click(linkByText(rowByText(container, 'funds'), '删除'))
    await confirmPopconfirm()
    expect(calls.some((call) => call.init.method === 'DELETE' && call.url === '/v3/graphs/g1/edges/3')).toBe(true)
  })

  it('accept sends the previewed candidate hash and reloads', async () => {
    const calls = stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    const accept = buttonByText(container, '接受升级')
    expect(accept).toBeDefined()
    expect(accept!.disabled).toBe(false)
    await click(accept!)
    const post = calls.find((call) => call.url.endsWith('/accept'))
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init.body))).toMatchObject({ candidate_hash: 'hash-2' })
    // View + preview reload after success.
    expect(calls.filter((call) => call.url.endsWith('/ontology-view')).length).toBeGreaterThanOrEqual(2)
  })

  it('accept is disabled with a visible reason when blocked or up to date', async () => {
    stubFetch(baseRoutes(previewBlocked))
    const blocked = await renderPage()
    expect(buttonByText(blocked, '接受升级')!.disabled).toBe(true)
    expect(blocked.textContent).toContain('bank')
    for (const root of roots.splice(0)) {
      await act(async () => root.unmount())
    }
    document.body.innerHTML = ''

    stubFetch(baseRoutes(previewNone))
    const current = await renderPage()
    expect(buttonByText(current, '接受升级')!.disabled).toBe(true)
    expect(current.textContent).toContain('无可用升级')
  })

  it('accept 409 keeps a persistent alert with the blocker report', async () => {
    const impact = {
      affected: {
        entityCount: 1, relationCount: 0, factCount: 0, eventCount: 0,
        samples: { entities: ['ent9'], relations: [], facts: [], events: [] },
      },
      blockers: [{ kind: 'missing_required', key: 'person.email', count: 1, sample: ['ent9'] }],
    }
    stubFetch(baseRoutes(previewAvailable, 409, {
      code: 'ontology_upgrade_blocked',
      message: '升级被阻止',
      details: { impact },
    }))
    const container = await renderPage()
    await click(buttonByText(container, '接受升级')!)
    const alert = container.querySelector('.ant-alert-error')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toContain('person.email')
    expect(alert!.textContent).toContain('ent9')
  })

  it('rollback confirms with a reason and reloads the view', async () => {
    const calls = stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    const historyRow = rowByText(container, 'eov0')
    await click(buttonByText(historyRow, '回滚')!)
    expect(modal().textContent).toContain('eov0')
    const reasonInput = modal().querySelector<HTMLInputElement>('input')
    expect(reasonInput).not.toBeNull()
    await setInputValue(reasonInput!, '行业升级有问题')
    await click(buttonByText(modal(), '确定')!)
    const post = calls.find((call) => call.url.endsWith('/rollback'))
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init.body))).toEqual({
      target_eov_public_id: 'eov0',
      reason: '行业升级有问题',
    })
    expect(calls.filter((call) => call.url.endsWith('/ontology-view')).length).toBeGreaterThanOrEqual(2)
  })

  it('renders the plugin-disabled page when semantic.graph is off', async () => {
    setGraphPlugin(false)
    stubFetch(baseRoutes(previewAvailable))
    const container = await renderPage()
    expect(container.textContent).toContain('已停用')
    expect(container.textContent).not.toContain('hash-1')
  })
})
