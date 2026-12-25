import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { NamespacePluginResponse, NamespaceResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveNamespaceSwitch, sidebarSections } from '../src/v3/shell/navigation'
import { NamespaceSwitcher } from '../src/v3/shell/NamespaceSwitcher'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import { initTestI18n } from './i18n'

function plugin(key: string, enabled: boolean): NamespacePluginResponse {
  return {
    key,
    name: key,
    version: '1.0.0',
    kinds: ['capability'],
    enabled,
    default_enabled: true,
    config: {},
    config_schema: { type: "object", properties: {}, additionalProperties: false },
    resource_types: [],
    stage: false,
    inputs: [],
    outputs: [],
  }
}

function namespace(id: string, name: string, isAdmin: boolean): NamespaceResponse {
  return {
    id,
    name,
    description: '',
    status: 'active',
    created_at: '2026-12-15T00:00:00.000Z',
    is_admin: isAdmin,
  }
}

function stubFetch() {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(String(url))
      if (String(url) === '/v3/namespaces') {
        return new Response(
          JSON.stringify({
            items: [
              namespace('ns1', '一', true),
              namespace('ns2', '二', true),
            ],
            nextCursor: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (String(url) === '/v3/namespaces/ns2/plugins') {
        return new Response(
          JSON.stringify({ items: [plugin('document.tags', true)] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error(`unexpected request: ${url}`)
    }),
  )
  return calls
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

function LocationProbe() {
  const location = useLocation()
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  )
}

async function render(node: ReactNode, path: string) {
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
          createElement(App, null, node),
        ),
      ),
    )
  })
  await flush()
  return container
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  useNamespacePluginsStore.setState({ entries: {} })
  useNamespaceStore.setState({
    namespaces: [namespace('ns1', '一', true), namespace('ns2', '二', true)],
    currentId: 'ns1',
    loaded: true,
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

describe('sidebarSections', () => {
  it('keeps plugin-driven entries in the fixed groups for admins', () => {
    const sections = sidebarSections({
      namespaceId: 'ns1',
      isAdmin: true,
      plugins: [plugin('document.tags', true), plugin('processing.workflow', false)],
      pluginsFailed: false,
    })
    expect(sections.map((section) => section.id)).toEqual([
      'workbench',
      'capabilities',
      'management',
    ])
    const workbench = sections[0]!.items.map((item) => item.id)
    const capabilities = sections[1]!.items.map((item) => item.id)
    const management = sections[2]!.items.map((item) => item.id)
    expect(workbench).toContain('overview')
    expect(workbench).toContain('sources')
    expect(workbench).toContain('docs')
    expect(workbench).toContain('search')
    expect(workbench).toContain('workflows')
    expect(capabilities).toContain('tags')
    expect(sections[1]!.items.find((item) => item.id === 'tags')?.path).toBe(
      '/namespaces/ns1/tags',
    )
    expect(management).toEqual(['capabilities', 'chunks', 'tasks', 'acl', 'settings'])
  })

  it('hides admin entries from members and plugin entries on failure', () => {
    const plugins = [
      plugin('document.tags', true),
      plugin('retrieval.lexicon', true),
      plugin('source.database', true),
    ]
    const member = sidebarSections({
      namespaceId: 'ns1',
      isAdmin: false,
      plugins,
      pluginsFailed: false,
    })
    expect(member.flatMap((section) => section.items.map((item) => item.id))).not.toContain(
      'tags',
    )
    expect(member.flatMap((section) => section.items.map((item) => item.id))).not.toContain(
      'lexicon',
    )
    expect(member.flatMap((section) => section.items.map((item) => item.id))).not.toContain(
      'settings',
    )
    expect(member.flatMap((section) => section.items.map((item) => item.id))).toContain(
      'database',
    )

    const failed = sidebarSections({
      namespaceId: 'ns1',
      isAdmin: true,
      plugins,
      pluginsFailed: true,
    })
    expect(failed.flatMap((section) => section.items.map((item) => item.id))).toEqual([
      'overview',
      'sources',
      'docs',
      'search',
      'workflows',
      'capabilities',
      'chunks',
      'tasks',
      'acl',
      'settings',
    ])
  })

  it('always shows workflows in the workbench regardless of plugin state', () => {
    const cases: Array<{
      plugins: readonly NamespacePluginResponse[] | undefined
      pluginsFailed: boolean
    }> = [
      { plugins: undefined, pluginsFailed: false },
      { plugins: undefined, pluginsFailed: true },
      { plugins: [], pluginsFailed: false },
      { plugins: [plugin('document.tags', true)], pluginsFailed: false },
      { plugins: [plugin('processing.workflow', false)], pluginsFailed: false },
    ]
    for (const input of cases) {
      const sections = sidebarSections({
        namespaceId: 'ns1',
        isAdmin: false,
        plugins: input.plugins,
        pluginsFailed: input.pluginsFailed,
      })
      const workbench = sections[0]!.items
      const workflows = workbench.find((item) => item.id === 'workflows')
      expect(workflows).toBeDefined()
      expect(workflows?.path).toBe('/namespaces/ns1/workflows')
    }
  })
})

describe('resolveNamespaceSwitch', () => {
  const tags = [plugin('document.tags', true)]

  it('keeps a plugin section when visible in the target namespace', () => {
    expect(
      resolveNamespaceSwitch({
        pathname: '/namespaces/ns1/tags',
        search: '',
        targetNamespaceId: 'ns2',
        targetIsAdmin: true,
        targetPlugins: tags,
        targetPluginsFailed: false,
      }),
    ).toEqual({ to: '/namespaces/ns2/tags' })
  })

  it('falls back to overview when the section is unavailable', () => {
    expect(
      resolveNamespaceSwitch({
        pathname: '/namespaces/ns1/tags',
        search: '?tab=tags',
        targetNamespaceId: 'ns2',
        targetIsAdmin: true,
        targetPlugins: [],
        targetPluginsFailed: false,
      }),
    ).toEqual({ to: '/namespaces/ns2/overview?tab=tags', fallbackFrom: 'tags' })
    expect(
      resolveNamespaceSwitch({
        pathname: '/namespaces/ns1/tags',
        search: '',
        targetNamespaceId: 'ns2',
        targetIsAdmin: false,
        targetPlugins: tags,
        targetPluginsFailed: false,
      }),
    ).toEqual({ to: '/namespaces/ns2/overview', fallbackFrom: 'tags' })
  })

  it('preserves kernel routes and query strings', () => {
    expect(
      resolveNamespaceSwitch({
        pathname: '/namespaces/ns1/docs',
        search: '?folder=f1',
        targetNamespaceId: 'ns2',
        targetIsAdmin: false,
        targetPlugins: undefined,
        targetPluginsFailed: true,
      }),
    ).toEqual({ to: '/namespaces/ns2/docs?folder=f1' })
  })

  it('keeps workflows when switching even if target plugins are missing or failed', () => {
    expect(
      resolveNamespaceSwitch({
        pathname: '/namespaces/ns1/workflows',
        search: '?tab=runs',
        targetNamespaceId: 'ns2',
        targetIsAdmin: false,
        targetPlugins: [],
        targetPluginsFailed: false,
      }),
    ).toEqual({ to: '/namespaces/ns2/workflows?tab=runs' })
    expect(
      resolveNamespaceSwitch({
        pathname: '/namespaces/ns1/workflows',
        search: '',
        targetNamespaceId: 'ns2',
        targetIsAdmin: false,
        targetPlugins: undefined,
        targetPluginsFailed: true,
      }),
    ).toEqual({ to: '/namespaces/ns2/workflows' })
  })
})

describe('NamespaceSwitcher', () => {
  it('opens with search, view-all link and navigates to the resolved route', async () => {
    localStorage.setItem('corekg.recent_namespaces', JSON.stringify(['ns1']))
    stubFetch()
    await render(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/namespaces/:id/tags',
          element: createElement(
            'div',
            null,
            createElement(NamespaceSwitcher),
            createElement(LocationProbe),
          ),
        }),
      ),
      '/namespaces/ns1/tags',
    )

    const trigger = document.body.querySelector(
      'button[aria-label="切换命名空间"]',
    ) as HTMLButtonElement | null
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.click()
    })
    await flush()

    expect(
      document.body.querySelector('input[placeholder="搜索命名空间"]'),
    ).not.toBeNull()
    expect(document.body.querySelector('a[href="/namespaces"]')).not.toBeNull()

    const buttons = Array.from(document.body.querySelectorAll('button'))
    const target = buttons.find((button) => button.textContent?.includes('二'))
    expect(target).toBeDefined()
    await act(async () => {
      target?.click()
    })
    await flush()

    expect(
      document.body.querySelector('[data-testid="location"]')?.textContent,
    ).toBe('/namespaces/ns2/tags')
    expect(useNamespaceStore.getState().currentId).toBe('ns2')
  })
})
