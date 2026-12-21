import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse, WorkflowProfileResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkflowsPage } from '../src/v3/pages/namespace/WorkflowsPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'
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

const parserSchema = {
  type: 'object' as const,
  properties: {
    chain: {
      type: 'array' as const,
      minItems: 1,
      items: { type: 'string' as const, enum: ['mineru', 'plaintext', 'excel'] },
    },
  },
  required: ['chain'],
  additionalProperties: false,
}

const indexSchema = {
  type: 'object' as const,
  properties: {
    chunkerVersion: { type: 'string' as const, minLength: 1, default: 'v1' },
  },
  required: ['chunkerVersion'],
  additionalProperties: false,
}

function plugin(overrides: Partial<NamespacePluginResponse>): NamespacePluginResponse {
  return {
    key: 'processing.workflow',
    name: 'processing.workflow',
    version: '1.0.0',
    kinds: ['capability'],
    enabled: true,
    default_enabled: true,
    config: {},
    config_schema: { type: 'object', properties: {}, additionalProperties: false },
    resource_types: [],
    ...overrides,
  }
}

function plugins(workflowEnabled = true): NamespacePluginResponse[] {
  return [
    plugin({ enabled: workflowEnabled, ui: { entry: 'workflows' } }),
    plugin({
      key: 'parser-router',
      name: 'parser-router',
      kinds: ['parser'],
      config_schema: parserSchema,
    }),
    plugin({
      key: 'passage.index',
      name: 'passage.index',
      kinds: ['index'],
      config_schema: indexSchema,
    }),
    plugin({
      key: 'passage.publish',
      name: 'passage.publish',
      kinds: ['publisher'],
      config_schema: { type: 'object', properties: {}, additionalProperties: false },
    }),
  ]
}

function profile(overrides: Partial<WorkflowProfileResponse> = {}): WorkflowProfileResponse {
  return {
    id: 'p1',
    name: '默认文本流程',
    version: 1,
    content_kind: 'text',
    stages: [
      { kind: 'parser', plugin: 'parser-router@1.0.0', config: { chain: ['mineru'] } },
      { kind: 'publisher', plugin: 'passage.publish@1.0.0', config: {} },
    ],
    corpus_governance: {},
    is_default: true,
    status: 'active',
    namespace_id: 'ns1',
    ...overrides,
  }
}

const pluginRoute = (enabled = true): RouteStub => ({
  method: 'GET',
  match: (url) => url === '/v3/namespaces/ns1/plugins',
  body: { items: plugins(enabled) },
})

function profilesRoute(items: WorkflowProfileResponse[]): RouteStub {
  return {
    method: 'GET',
    match: (url) => url === '/v3/processing-profiles?namespace_id=ns1',
    body: { items },
  }
}

function setup(admin = true) {
  useNamespaceStore.setState({
    namespaces: [
      {
        id: 'ns1',
        name: '一',
        description: '',
        status: 'active',
        created_at: '2026-12-15T00:00:00.000Z',
        is_admin: admin,
      },
    ],
    currentId: 'ns1',
    loaded: true,
    loading: false,
  })
}

function stubMatchMedia() {
  const getComputedStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getComputedStyle(element))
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

async function render(path = '/namespaces/ns1/workflows') {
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
          LoginGlobalContext.Provider,
          {
            value: {
              version: { refresh: () => {} },
              admin: { admin: [], adminIds: [] },
              commonInfo: { refresh: () => {} },
              messageNotificationCount: { count: 0, refresh: () => {} },
            } as never,
          },
          createElement(
            App,
            null,
            createElement(
              Routes,
              null,
              createElement(Route, {
                path: '/namespaces/:id/workflows',
                element: createElement(WorkflowsPage),
              }),
            ),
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

function drawer(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-drawer-content')
  expect(element).not.toBeNull()
  return element!
}

async function setInput(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(() => {
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

async function chooseOption(selector: Element, text: string) {
  await act(() => {
    selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  await flush()
  const option = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).find(
    (item) => item.textContent?.includes(text),
  )
  expect(option).toBeDefined()
  await click(option!)
}

async function addStage(pluginName: string) {
  const add = buttonByText(drawer(), '添加阶段')
  expect(add).toBeDefined()
  await click(add!)
  const menu = drawer().querySelector<HTMLElement>('.workflow-add-stage-menu')
  expect(menu).not.toBeNull()
  const option = Array.from(menu!.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(pluginName),
  )
  expect(option).toBeDefined()
  await click(option!)
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  setup()
  useNamespacePluginsStore.setState({ entries: {} })
  useLocalStore.setState({
    token: 'token',
    userInfo: { id: '', name: '', avatar: '', uinId: '' },
    uinList: [],
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('WorkflowsPage', () => {
  it('groups profiles by name and lists versions, current badge and stage summary', async () => {
    const second = profile({ id: 'p2', version: 2, is_default: false })
    const excel = profile({
      id: 'p3',
      name: 'Excel 流程',
      content_kind: 'excel',
      stages: [
        { kind: 'parser', plugin: 'parser-router@1.0.0', config: { chain: ['excel'] } },
        { kind: 'publisher', plugin: 'passage.publish@1.0.0', config: {} },
      ],
    })
    const calls = stubFetch([
      pluginRoute(),
      profilesRoute([profile(), second, excel]),
    ])
    const container = await render()

    expect(calls.some((call) => call.url === '/v3/processing-profiles?namespace_id=ns1')).toBe(true)
    const cards = Array.from(container.querySelectorAll('.ant-card'))
    const textCard = cards.find(
      (card) => card.querySelector('.ant-card-head-title')?.textContent === '默认文本流程',
    )
    expect(textCard).toBeDefined()
    const versions = Array.from(textCard!.querySelectorAll('.workflow-version')).map(
      (node) => node.textContent,
    )
    expect(versions).toEqual(['v2', 'v1'])
    expect(textCard!.textContent).toContain('当前启用')
    expect(textCard!.textContent).toContain('解析路由')
    expect(textCard!.textContent).toContain('parser-router@1.0.0')
    expect(textCard!.textContent).toContain('发布语段')
    expect(container.textContent).toContain('Excel 流程')
    expect(container.textContent).toContain('Excel')
  })

  it('shows Save version body on edit-as-new-version and activates non-default versions', async () => {
    const calls = stubFetch([
      pluginRoute(),
      profilesRoute([profile(), profile({ id: 'p2', version: 2, is_default: false })]),
      {
        method: 'PUT',
        match: (url) => url === '/v3/processing-profiles/p1',
        body: profile({ id: 'p3', version: 3, is_default: false }),
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/processing-profiles/p2/activate',
        body: profile({ id: 'p2', version: 2, is_default: true }),
      },
    ])
    const container = await render()

    const editButtons = Array.from(container.querySelectorAll('button')).filter(
      (button) => button.textContent?.replace(/\s+/g, '') === '编辑为新版本',
    )
    expect(editButtons.length).toBe(2)
    await click(editButtons[1]!)
    expect(drawer().textContent).toContain('编辑为新版本')
    const name = drawer().querySelector<HTMLInputElement>('input[aria-label="流程名称"]')!
    expect(name.value).toBe('默认文本流程')
    expect(name.disabled).toBe(true)
    expect(drawer().querySelectorAll('.workflow-stage')).toHaveLength(2)

    await click(buttonByText(drawer(), '保存')!)
    const put = calls.find((call) => call.init.method === 'PUT')
    expect(put?.url).toBe('/v3/processing-profiles/p1')
    expect(JSON.parse(String(put?.init.body))).toEqual({
      namespace_id: 'ns1',
      stages: [
        { kind: 'parser', plugin: 'parser-router@1.0.0', config: { chain: ['mineru'] } },
        { kind: 'publisher', plugin: 'passage.publish@1.0.0', config: {} },
      ],
    })

    const activate = buttonByText(container, '激活')
    expect(activate).toBeDefined()
    await click(activate!)
    const post = calls.find(
      (call) => call.init.method === 'POST' && call.url.endsWith('/activate'),
    )
    expect(post?.url).toBe('/v3/processing-profiles/p2/activate')
    expect(JSON.parse(String(post?.init.body))).toEqual({ namespace_id: 'ns1' })
    expect(document.body.textContent).toContain('已启用流程「默认文本流程」v2')
    expect(
      calls.filter((call) => call.url === '/v3/processing-profiles?namespace_id=ns1').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('validates new flow stages and renders SchemaForm config in the stage', async () => {
    const calls = stubFetch([
      pluginRoute(),
      profilesRoute([]),
      {
        method: 'POST',
        match: (url) => url === '/v3/processing-profiles',
        body: profile({ id: 'p9', version: 1 }),
      },
    ])
    const container = await render()
    await click(buttonByText(container, '新建流程')!)
    expect(drawer().textContent).toContain('新建流程')

    await click(buttonByText(drawer(), '保存')!)
    expect(drawer().textContent).toContain('请输入流程名称')
    expect(drawer().textContent).toContain('解析阶段必须且只能有一个，并位于第一')
    expect(drawer().textContent).toContain('发布阶段必须且只能有一个，并位于最后')
    expect(calls.filter((call) => call.init.method === 'POST')).toHaveLength(0)

    await setInput(drawer().querySelector<HTMLInputElement>('input[aria-label="流程名称"]')!, '新流程')
    // Adding publisher first then parser violates parser-first and publisher-last rules.
    await addStage('发布语段')
    await addStage('解析路由')
    await click(buttonByText(drawer(), '保存')!)
    expect(drawer().textContent).toContain('解析阶段必须且只能有一个，并位于第一')
    expect(calls.filter((call) => call.init.method === 'POST')).toHaveLength(0)

    await click(buttonByText(drawer(), '取消')!)
    await click(buttonByText(container, '新建流程')!)
    await setInput(drawer().querySelector<HTMLInputElement>('input[aria-label="流程名称"]')!, '新流程')
    await addStage('解析路由')
    await addStage('切块与索引')
    await addStage('切块与索引')
    await addStage('发布语段')
    expect(drawer().querySelectorAll('.workflow-stage')).toHaveLength(4)
    expect(drawer().querySelector('.workflow-stage input[aria-label="chain"], .workflow-stage .ant-select-multiple')).not.toBeNull()
    await click(buttonByText(drawer(), '保存')!)
    expect(drawer().textContent).toContain('索引阶段最多一个')
    expect(drawer().textContent).toContain('必填项')

    const contentSelect = drawer().querySelector<HTMLElement>('.workflow-content-kind .ant-select-selector')!
    await chooseOption(contentSelect, 'Excel')
    await click(buttonByText(drawer(), '保存')!)
    expect(drawer().textContent).toContain('Excel 内容类型仅支持解析与发布阶段')
    expect(calls.filter((call) => call.init.method === 'POST')).toHaveLength(0)
  }, 15000)

  it('creates a valid flow with configured stage after SchemaForm validation passes', async () => {
    const calls = stubFetch([
      pluginRoute(),
      profilesRoute([]),
      {
        method: 'POST',
        match: (url) => url === '/v3/processing-profiles',
        body: profile({ id: 'p9', version: 1 }),
      },
    ])
    const container = await render()
    await click(buttonByText(container, '新建流程')!)
    await setInput(drawer().querySelector<HTMLInputElement>('input[aria-label="流程名称"]')!, '新流程')
    await addStage('解析路由')
    await addStage('发布语段')
    await click(buttonByText(drawer(), '保存')!)
    expect(drawer().textContent).toContain('必填项')
    expect(calls.filter((call) => call.init.method === 'POST')).toHaveLength(0)

    const chainSelect = drawer().querySelector<HTMLElement>(
      '.workflow-stage .ant-select-multiple .ant-select-selector',
    )!
    await chooseOption(chainSelect, 'mineru')
    await click(buttonByText(drawer(), '保存')!)
    const post = calls.find((call) => call.init.method === 'POST')
    expect(post?.url).toBe('/v3/processing-profiles')
    expect(JSON.parse(String(post?.init.body))).toEqual({
      namespace_id: 'ns1',
      name: '新流程',
      content_kind: 'text',
      stages: [
        { kind: 'parser', plugin: 'parser-router@1.0.0', config: { chain: ['mineru'] } },
        { kind: 'publisher', plugin: 'passage.publish@1.0.0', config: {} },
      ],
    })
    expect(document.body.querySelector('.ant-drawer-content')).toBeNull()
  }, 15000)

  it('keeps editor input, shows 409 error and reloads plugins', async () => {
    const calls = stubFetch([
      pluginRoute(),
      profilesRoute([]),
      {
        method: 'POST',
        match: (url) => url === '/v3/processing-profiles',
        status: 409,
        body: { code: 'plugin_disabled', message: 'plugin_disabled:parser-router' },
      },
    ])
    const container = await render()
    await click(buttonByText(container, '新建流程')!)
    await setInput(drawer().querySelector<HTMLInputElement>('input[aria-label="流程名称"]')!, '新流程')
    await addStage('解析路由')
    await addStage('发布语段')
    const chainSelect = drawer().querySelector<HTMLElement>(
      '.workflow-stage .ant-select-multiple .ant-select-selector',
    )!
    await chooseOption(chainSelect, 'mineru')
    await click(buttonByText(drawer(), '保存')!)

    expect(drawer().textContent).toContain('plugin_disabled:parser-router')
    expect(
      drawer().querySelector<HTMLInputElement>('input[aria-label="流程名称"]')!.value,
    ).toBe('新流程')
    expect(
      calls.filter(
        (call) =>
          call.init.method === 'GET' && call.url === '/v3/namespaces/ns1/plugins',
      ).length,
    ).toBeGreaterThanOrEqual(2)
  }, 15000)

  it('shows run history, filters by status and opens run detail steps', async () => {
    const runs = {
      items: [
        {
          id: 'r1',
          status: 'running',
          current_step: 1,
          error: '',
          profile_id: 'p1',
          profile_name: '默认文本流程',
          profile_version: 1,
          document_id: 'doc1',
          document_title: '合同.pdf',
          started_at: '2026-01-01T00:00:00.000Z',
          finished_at: null,
        },
        {
          id: 'r2',
          status: 'failed',
          current_step: 2,
          error: 'parser failed',
          profile_id: 'p1',
          profile_name: '默认文本流程',
          profile_version: 1,
          document_id: 'doc2',
          document_title: '报价.pdf',
          started_at: '2026-01-02T00:00:00.000Z',
          finished_at: '2026-01-02T00:05:00.000Z',
        },
      ],
      total: 2,
      offset: 0,
      limit: 20,
    }
    const calls = stubFetch([
      pluginRoute(),
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/pipeline-runs?'),
        body: runs,
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/pipeline-runs/r1?namespace_id=ns1',
        body: {
          ...runs.items[0],
          steps: [
            {
              id: 's1',
              step_no: 1,
              kind: 'parser',
              plugin: 'parser-router',
              plugin_version: '1.0.0',
              config: { chain: ['mineru'] },
              config_hash: 'h1',
              status: 'succeeded',
              input: {},
              output: { pages: 3 },
              error: '',
            },
            {
              id: 's2',
              step_no: 2,
              kind: 'publisher',
              plugin: 'passage.publish',
              plugin_version: '1.0.0',
              config: {},
              config_hash: 'h2',
              status: 'failed',
              input: {},
              output: {},
              error: 'boom',
            },
          ],
        },
      },
    ])
    const container = await render('/namespaces/ns1/workflows?tab=runs')

    expect(calls.some((call) => call.url === '/v3/pipeline-runs?namespace_id=ns1&limit=20&offset=0')).toBe(true)
    expect(container.textContent).toContain('合同.pdf')
    expect(
      container.querySelector('a[href="/namespaces/ns1/docs?doc=doc1"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain('默认文本流程 v1')
    expect(container.textContent).toContain('运行中')
    expect(container.textContent).toContain('失败')
    expect(container.textContent).toContain('parser failed')

    const filterSelect = container.querySelector<HTMLElement>('.ant-select-selector')!
    await chooseOption(filterSelect, '失败')
    expect(
      calls.some(
        (call) =>
          call.url.startsWith('/v3/pipeline-runs?') && call.url.includes('status=failed'),
      ),
    ).toBe(true)

    const view = buttonByText(container, '查看')
    expect(view).toBeDefined()
    await click(view!)
    await flush()
    expect(drawer().textContent).toContain('运行详情')
    expect(drawer().textContent).toContain('第 1 步')
    expect(drawer().textContent).toContain('解析')
    expect(drawer().textContent).toContain('parser-router@1.0.0')
    expect(drawer().textContent).toContain('成功')
    expect(drawer().textContent).toContain('"mineru"')
    expect(drawer().textContent).toContain('第 2 步')
    expect(drawer().textContent).toContain('boom')
    expect(drawer().textContent).toContain('"pages"')
  }, 15000)

  it('keeps data read-only and hides writes when processing.workflow is disabled', async () => {
    stubFetch([pluginRoute(false), profilesRoute([profile()])])
    const container = await render()

    expect(container.textContent).toContain('当前为只读视图')
    expect(container.textContent).toContain('默认文本流程')
    expect(buttonByText(container, '新建流程')).toBeUndefined()
    expect(buttonByText(container, '编辑为新版本')).toBeUndefined()
    expect(buttonByText(container, '激活')).toBeUndefined()
    expect(container.textContent).not.toContain('仅命名空间管理员')
  })

  it('hides writes for non-admin members while keeping data visible', async () => {
    setup(false)
    stubFetch([pluginRoute(true), profilesRoute([profile(), profile({ id: 'p2', version: 2, is_default: false })])])
    const container = await render()

    expect(container.textContent).not.toContain('当前为只读视图')
    expect(container.textContent).toContain('默认文本流程')
    expect(buttonByText(container, '新建流程')).toBeUndefined()
    expect(buttonByText(container, '编辑为新版本')).toBeUndefined()
    expect(buttonByText(container, '激活')).toBeUndefined()
  })
})
