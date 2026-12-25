import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  listNamespacePlugins,
  updateNamespacePlugin,
} from '../src/api/v3/domains/plugins'
import { CapabilitiesPage } from '../src/v3/pages/namespace/CapabilitiesPage'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { PLUGIN_CATALOG } from '../src/v3/plugins/catalog'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'
import { initTestI18n } from './i18n'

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
    modelProfileId: { type: 'integer' as const, exclusiveMinimum: 0 },
  },
  required: ['chunkerVersion'],
  additionalProperties: false,
}

function setNativeValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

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
      if (route === undefined) {
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }
      return new Response(route.status === 204 ? null : JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

function plugin(overrides: Partial<NamespacePluginResponse>): NamespacePluginResponse {
  return {
    key: 'document.tags',
    name: 'document.tags',
    version: '1.0.0',
    kinds: ['capability'],
    enabled: true,
    default_enabled: true,
    config: {},
    config_schema: { type: "object", properties: {}, additionalProperties: false },
    resource_types: [],
    stage: false,
    inputs: [],
    outputs: [],
    ui: { entry: 'tags' },
    ...overrides,
  }
}

function allBuiltins(disabled: readonly string[]): NamespacePluginResponse[] {
  return PLUGIN_CATALOG.map((entry) =>
    plugin({
      key: entry.key,
      name: entry.key,
      enabled: !disabled.includes(entry.key),
      ui: entry.entry === undefined ? undefined : { entry: entry.entry },
    }),
  )
}

function setupNamespace(namespaces: Array<{ id: string; name: string; is_admin: boolean }>) {
  useNamespaceStore.setState({
    namespaces: namespaces.map((item) => ({
      id: item.id,
      name: item.name,
      description: '',
      status: 'active',
      created_at: '2026-12-15T00:00:00.000Z',
      is_admin: item.is_admin,
    })),
    currentId: namespaces[0]?.id ?? null,
    loaded: true,
  })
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

function mount() {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  return { container, root }
}

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function render(node: ReactNode, path = '/') {
  stubMatchMedia()
  const { container, root } = mount()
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
          createElement(App, null, node),
        ),
      ),
    )
  })
  await flush()
  return container
}

/** 反复冲刷微任务与定时器，直到 fetch 链完成渲染。 */
async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function renderCapabilities(path = '/namespaces/ns1/capabilities') {
  return render(
    createElement(
      Routes,
      null,
      createElement(Route, {
        path: '/namespaces/:id/capabilities',
        element: createElement(CapabilitiesPage),
      }),
    ),
    path,
  )
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  useNamespaceStore.setState({ namespaces: [], currentId: null, loaded: false, loading: false })
  useNamespacePluginsStore.setState({ entries: {} })
  useLocalStore.setState({
    token: 'token',
    userInfo: { id: '', name: '', avatar: '', uinId: '' },
    uinList: [],
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function row(container: Element, key: string): Element {
  const found = container.querySelector(`[data-plugin-key="${key}"]`)
  if (found === null) throw new Error(`missing plugin row: ${key}`)
  return found
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  const target = text.replace(/\s+/g, '')
  return Array.from(root.querySelectorAll('button')).find(
    (button) => button.textContent?.replace(/\s+/g, '') === target,
  )
}

describe('namespace plugins UI', () => {
  it('lists and updates namespace plugins via v3 REST', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns_1/plugins',
        body: { items: [plugin({})] },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns_1/plugins/document.tags',
        body: plugin({ enabled: false }),
      },
    ])

    const list = await listNamespacePlugins('ns_1')
    expect(list.items[0]?.key).toBe('document.tags')

    const updated = await updateNamespacePlugin('ns_1', 'document.tags', { enabled: false })
    expect(updated.enabled).toBe(false)

    const put = calls.find((call) => call.init.method === 'PUT')
    expect(put?.url).toBe('/v3/namespaces/ns_1/plugins/document.tags')
    expect(JSON.parse(String(put?.init.body))).toEqual({ enabled: false })
  })

  it('renders the three plugin groups with counts, copy and namespaced entry links', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: allBuiltins(['source.manual', 'document.qa']),
        },
      },
    ])

    const container = await renderCapabilities()
    for (const copy of [
      '来源接入',
      '处理流程',
      '知识能力',
      '已启用 9 / 10',
      '已启用 15 / 15',
      '已启用 10 / 11',
      '标签与分类',
      '管理标签分类与标签',
      'document.tags',
      '1.0.0',
      '已启用',
      '已停用',
    ]) {
      expect(container.textContent).toContain(copy)
    }
    expect(container.querySelector('code')?.textContent).toBe('source.file')
    expect(container.querySelector('a[href="/namespaces/ns1/tags"]')).not.toBeNull()
    expect(container.querySelector('a[href="/settings/tag-group"]')).toBeNull()
    expect(container.querySelector('a[href="/graph"]')).toBeNull()
    expect(container.querySelectorAll('[data-plugin-key]')).toHaveLength(36)
  })

  it('toggles a plugin, updates the shared store and shows a read-only entry after disabling', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({ key: 'document.tags', ui: { entry: 'tags' } }),
            plugin({ key: 'source.file' }),
          ],
        },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/document.tags',
        body: plugin({ key: 'document.tags', enabled: false, ui: { entry: 'tags' } }),
      },
    ])

    const container = await renderCapabilities()
    const tagsRow = row(container, 'document.tags')
    expect(tagsRow.textContent).toContain('已启用')
    expect(tagsRow.querySelector('a[href="/namespaces/ns1/tags"]')?.textContent).toBe('打开')

    const toggle = tagsRow.querySelector('[role="switch"][aria-label="停用 标签与分类"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
    await click(toggle!)

    const put = calls.find((call) => call.init.method === 'PUT')
    expect(put?.url).toBe('/v3/namespaces/ns1/plugins/document.tags')
    expect(JSON.parse(String(put?.init.body))).toEqual({ enabled: false })

    const updatedRow = row(container, 'document.tags')
    expect(updatedRow.textContent).toContain('已停用')
    expect(updatedRow.querySelector('a[href="/namespaces/ns1/tags"]')?.textContent).toBe(
      '查看已有数据（只读）',
    )
    expect(buttonByText(updatedRow, '打开')).toBeUndefined()
    expect(
      useNamespacePluginsStore
        .getState()
        .entries.ns1?.items.find((item) => item.key === 'document.tags')?.enabled,
    ).toBe(false)
  })

  it('rolls back a failed toggle, shows an inline error and retries the request', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [plugin({ key: 'document.tags', ui: { entry: 'tags' } })],
        },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/document.tags',
        status: 500,
        body: { code: 'internal', message: 'boom' },
      },
    ])

    const container = await renderCapabilities()
    const toggle = container.querySelector('[role="switch"][aria-label="停用 标签与分类"]')
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
    await click(toggle!)

    const failedRow = row(container, 'document.tags')
    expect(
      failedRow.querySelector('[role="switch"][aria-label="停用 标签与分类"]')?.getAttribute(
        'aria-checked',
      ),
    ).toBe('true')
    expect(failedRow.textContent).toContain('切换插件失败')
    expect(failedRow.textContent).toContain('boom')
    const retry = buttonByText(failedRow, '重试')
    expect(retry).toBeDefined()
    expect(calls.filter((call) => call.init.method === 'PUT')).toHaveLength(1)

    await click(retry!)
    expect(calls.filter((call) => call.init.method === 'PUT')).toHaveLength(2)
  })

  it('shows members a read-only notice without switches and respects admin-only entries', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: false }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({ key: 'document.tags', ui: { entry: 'tags' } }),
            plugin({
              key: 'retrieval.lexicon',
              enabled: false,
              ui: { entry: 'lexicon' },
            }),
            plugin({ key: 'document.qa', enabled: false, ui: { entry: 'qa' } }),
          ],
        },
      },
    ])

    const container = await renderCapabilities()
    expect(container.textContent).toContain('仅命名空间管理员可以启停插件')
    expect(container.querySelector('[role="switch"]')).toBeNull()
    expect(container.querySelector('a[href="/namespaces/ns1/tags"]')).toBeNull()
    expect(container.querySelector('a[href="/namespaces/ns1/lexicon"]')).toBeNull()
    expect(row(container, 'document.qa').querySelector('a[href="/namespaces/ns1/qa"]')?.textContent).toBe(
      '查看已有数据（只读）',
    )
  })

  it('opens a details drawer with metadata, config summary and read-only entry, then closes it', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({
              key: 'semantic.graph',
              enabled: false,
              kinds: ['capability', 'transform'],
              resource_types: ['document', 'passage'],
              config: { threshold: 0.8 },
              ui: { entry: 'graph' },
            }),
            plugin({ key: 'source.file', config: {}, ui: undefined }),
          ],
        },
      },
    ])

    const container = await renderCapabilities()
    const details = buttonByText(row(container, 'semantic.graph'), '详情')
    expect(details).toBeDefined()
    await click(details!)

    expect(document.body.querySelector('.ant-drawer-content')?.textContent).toContain('插件详情')
    for (const copy of [
      'semantic.graph',
      '1.0.0',
      'capability, transform',
      'document, passage',
      '"threshold": 0.8',
      '语义图谱',
    ]) {
      expect(document.body.textContent).toContain(copy)
    }
    expect(
      document.body.querySelector('.ant-drawer-content a[href="/namespaces/ns1/graph"]')
        ?.textContent,
    ).toBe('查看已有数据（只读）')

    const close = document.body.querySelector('.ant-drawer-close')
    expect(close).not.toBeNull()
    await click(close!)
    await wait(400)
    expect(document.body.querySelector('.ant-drawer-content')).toBeNull()

    const emptyConfigDetails = buttonByText(row(container, 'source.file'), '详情')
    expect(emptyConfigDetails).toBeDefined()
    await click(emptyConfigDetails!)
    expect(document.body.querySelector('.ant-drawer-content')?.textContent).toContain(
      '该插件没有可配置项',
    )
  })

  it('validates and saves parser config via schema form', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({
              key: 'parser-router',
              name: 'parser-router',
              kinds: ['parser'],
              config: {},
              config_schema: parserSchema,
              ui: undefined,
            }),
          ],
        },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/parser-router',
        body: plugin({
          key: 'parser-router',
          name: 'parser-router',
          kinds: ['parser'],
          config: { chain: ['mineru'] },
          config_schema: parserSchema,
          ui: undefined,
        }),
      },
    ])
    const container = await renderCapabilities()
    await click(buttonByText(row(container, 'parser-router'), '详情')!)
    const drawer = () => document.body.querySelector('.ant-drawer-content')!
    const edit = buttonByText(drawer(), '编辑配置')
    expect(edit).toBeDefined()
    await click(edit!)
    await click(buttonByText(drawer(), '保存')!)
    expect(drawer().textContent).toContain('必填项')
    expect(calls.filter((call) => call.init.method === 'PUT')).toHaveLength(0)

    const selector = drawer().querySelector<HTMLElement>('.ant-select-selector')
    await act(() => {
      selector?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    await flush()
    const option = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).find(
      (item) => item.textContent?.includes('mineru'),
    )
    await click(option!)
    await click(buttonByText(drawer(), '保存')!)
    const puts = calls.filter((call) => call.init.method === 'PUT')
    expect(puts).toHaveLength(1)
    expect(puts[0]?.init.body).toBe(JSON.stringify({ config: { chain: ['mineru'] } }))
    expect(() => buttonByText(drawer(), '编辑配置')).not.toThrow()
    expect(drawer().textContent).toContain('"chain"')
    expect(drawer().textContent).not.toContain('保存')
  })

  it('keeps input and shows backend error when config save fails', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({
              key: 'passage.index',
              name: 'passage.index',
              kinds: ['index'],
              config: { chunkerVersion: 'v1' },
              config_schema: indexSchema,
              ui: undefined,
            }),
          ],
        },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/plugins/passage.index',
        status: 400,
        body: { code: 'invalid_argument', message: 'bad config' },
      },
    ])
    const container = await renderCapabilities()
    await click(buttonByText(row(container, 'passage.index'), '详情')!)
    const drawer = () => document.body.querySelector('.ant-drawer-content')!
    await click(buttonByText(drawer(), '编辑配置')!)
    const input = drawer().querySelector<HTMLInputElement>('input[aria-label="chunkerVersion"]')!
    expect(input.value).toBe('v1')
    await act(() => setNativeValue(input, 'v2'))
    await click(buttonByText(drawer(), '保存')!)
    expect(drawer().textContent).toContain('bad config')
    expect(
      drawer().querySelector<HTMLInputElement>('input[aria-label="chunkerVersion"]')?.value,
    ).toBe('v2')
  })

  it('hides edit for empty or unsupported schemas and for non-admins', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: {
          items: [
            plugin({
              key: 'parser-router',
              name: 'parser-router',
              kinds: ['parser'],
              config: {},
              config_schema: parserSchema,
              ui: undefined,
            }),
            plugin({
              key: 'source.file',
              config: {},
              config_schema: { type: 'object', properties: {}, additionalProperties: false },
              ui: undefined,
            }),
            plugin({
              key: 'semantic.graph',
              config: {},
              config_schema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
                unsupported: true,
              },
              ui: { entry: 'graph' },
            }),
          ],
        },
      },
    ])
    const container = await renderCapabilities()
    await click(buttonByText(row(container, 'source.file'), '详情')!)
    expect(buttonByText(document.body.querySelector('.ant-drawer-content')!, '编辑配置')).toBeUndefined()
    await click(document.body.querySelector('.ant-drawer-close')!)
    await wait(400)
    await click(buttonByText(row(container, 'semantic.graph'), '详情')!)
    expect(document.body.querySelector('.ant-drawer-content')?.textContent).toContain(
      '当前插件配置包含暂不支持的字段',
    )
    expect(buttonByText(document.body.querySelector('.ant-drawer-content')!, '编辑配置')).toBeUndefined()
    await click(document.body.querySelector('.ant-drawer-close')!)
    await wait(400)

    setupNamespace([{ id: 'ns1', name: '一', is_admin: false }])
    useNamespacePluginsStore.setState({ entries: {} })
    const readOnly = await renderCapabilities()
    await click(buttonByText(row(readOnly, 'parser-router'), '详情')!)
    expect(buttonByText(document.body.querySelector('.ant-drawer-content')!, '编辑配置')).toBeUndefined()
    expect(document.body.querySelector('.ant-drawer-content')?.textContent).toContain(
      '仅命名空间管理员可以编辑配置',
    )
  })

  it('shows an empty state for no plugins and an error state with retry when loading fails', async () => {
    setupNamespace([{ id: 'ns1', name: '一', is_admin: true }])
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        body: { items: [] },
      },
    ])
    const emptyContainer = await renderCapabilities()
    expect(emptyContainer.textContent).toContain('该命名空间暂无能力插件')

    useNamespacePluginsStore.setState({ entries: {} })
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/plugins',
        status: 500,
        body: { code: 'internal', message: 'boom' },
      },
    ])
    const errorContainer = await renderCapabilities()
    expect(errorContainer.textContent).toContain('加载插件失败')
    expect(errorContainer.textContent).toContain('boom')
    expect(buttonByText(errorContainer, '重试')).toBeDefined()
  })

})
