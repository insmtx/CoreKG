import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import type { NamespaceResponse } from '@corekg/contracts'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TasksPage } from '../src/v3/pages/namespace/TasksPage'
import { ChunkVerificationPage } from '../src/v3/pages/namespace/ChunkVerificationPage'
import { AclPage } from '../src/v3/pages/namespace/AclPage'
import { AuditPage } from '../src/v3/pages/AuditPage'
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
      if (String(url).includes('/audit-logs/export')) {
        return new Response('id,action\n1,document.delete\n', {
          status: route.status ?? 200,
          headers: { 'content-type': 'text/csv' },
        })
      }
      return new Response(route.status === 204 ? null : JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

function namespace(isAdmin = true): NamespaceResponse {
  return {
    id: 'ns1',
    name: '测试空间',
    description: '',
    status: 'active',
    created_at: '2026-12-15T00:00:00.000Z',
    is_admin: isAdmin,
  }
}

function setupNamespace(isAdmin = true) {
  useNamespaceStore.setState({
    namespaces: [namespace(isAdmin)],
    currentId: 'ns1',
    loaded: true,
    loading: false,
  })
}

function setupUser(role: string) {
  useLocalStore.setState({
    token: 'token',
    userInfo: { id: 'u1', name: '张三', avatar: '', uinId: 1 },
    uinList: [
      {
        id: '1',
        role,
        uinName: '张三',
        companyName: '测试公司',
        companyStatus: 'active',
        subjectType: 'user',
        subjectId: 'u1',
        uinStatus: 'active',
      },
    ],
  })
}

function LocationProbe() {
  const location = useLocation()
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  )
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

async function render(
  path: string,
  routePath: string,
  element: ReactNode,
) {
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
                path: routePath,
                element: createElement(
                  'div',
                  null,
                  element,
                  createElement(LocationProbe),
                ),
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

function locationText(): string {
  return document.body.querySelector('[data-testid="location"]')?.textContent ?? ''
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

function setNativeValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeAll(async () => {
  await initTestI18n()
})

beforeEach(() => {
  localStorage.clear()
  setupNamespace(true)
  setupUser('sys_user')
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

describe('management pages', () => {
  it('renders tasks from the read-only endpoint and paginates through URL state', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/namespaces/ns1/tasks?') && !url.includes('cursor='),
        body: {
          items: [
            {
              id: 'job1',
              namespace_id: 'ns1',
              queue: 'parse',
              job_type: 'parse.document',
              status: 'failed',
              priority: 3,
              attempts: 2,
              max_attempts: 5,
              progress: 40,
              last_error: 'parser failed',
              trace_id: 'trace-1',
              available_at: '2026-12-20T01:00:00.000Z',
              created_at: '2026-12-20T00:00:00.000Z',
              updated_at: '2026-12-20T00:01:00.000Z',
              finished_at: '2026-12-20T00:02:00.000Z',
              dead_letter_at: null,
              cancel_requested: false,
            },
          ],
          next_cursor: '42',
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/namespaces/ns1/tasks?') && url.includes('cursor=42'),
        body: { items: [], next_cursor: null },
      },
    ])
    const root = await render(
      '/namespaces/ns1/tasks?status=failed',
      '/namespaces/:id/tasks',
      createElement(TasksPage),
    )
    expect(calls[0]?.url).toContain('/v3/namespaces/ns1/tasks?')
    expect(calls[0]?.url).toContain('status=failed')
    expect(root.textContent).toContain('parse.document')
    expect(root.textContent).toContain('parser failed')
    expect(root.textContent).toContain('失败')

    const next = buttonByText(root, '下一页')
    expect(next).toBeDefined()
    await click(next!)
    expect(locationText()).toContain('cursor=42')
    expect(calls.some((call) => call.url.includes('cursor=42'))).toBe(true)
    expect(root.textContent).toContain('暂无任务')
  })

  it('verifies passages for a selected document and version', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents?namespace_id=ns1'),
        body: {
          items: [
            {
              id: 'doc1',
              namespace_id: 'ns1',
              source_id: null,
              title: '合同.pdf',
              mime_type: 'application/pdf',
              current_version_id: 1,
              status: 'active',
              created_at: '2026-12-20T00:00:00.000Z',
            },
          ],
          next_cursor: null,
        },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1',
        body: {
          document: {
            id: 'doc1',
            namespace_id: 'ns1',
            source_id: null,
            title: '合同.pdf',
            mime_type: 'application/pdf',
            current_version_id: 1,
            status: 'active',
            created_at: '2026-12-20T00:00:00.000Z',
          },
          versions: [
            {
              id: 'v1',
              version_no: 1,
              content_hash: 'hash',
              size: 100,
              mime_type: 'application/pdf',
              content_kind: 'text',
              parse_status: 'parsed',
              index_status: 'indexed',
              status: 'active',
              parse_error: '',
              page_count: 2,
              chunk_count: 1,
              created_at: '2026-12-20T00:00:00.000Z',
            },
          ],
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents/doc1/passages?'),
        body: {
          items: [
            {
              public_id: 'p1',
              section_no: 1,
              content: '第一条 合同正文',
              content_type: 'text',
              heading_path: ['第一章'],
              page_start: 1,
              page_end: 2,
            },
          ],
          next_cursor: null,
        },
      },
    ])
    const root = await render(
      '/namespaces/ns1/chunks?doc=doc1&version=v1',
      '/namespaces/:id/chunks',
      createElement(ChunkVerificationPage),
    )
    expect(calls.some((call) => call.url.includes('/v3/documents/doc1/passages?'))).toBe(true)
    expect(root.textContent).toContain('第一条 合同正文')
    expect(root.textContent).toContain('第一章')

    const view = buttonByText(root, '查看')
    expect(view).toBeDefined()
    await click(view!)
    expect(root.textContent).toContain('p1')
    expect(root.textContent).toContain('1 - 2')
  })

  it('edits namespace ACL and document bans', async () => {
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/members?limit=100',
        body: {
          items: [
            {
              id: 'm1',
              userId: 'u1',
              email: 'alice@example.com',
              phone: null,
              name: 'Alice',
              avatarUrl: null,
              bio: null,
              sysRole: 'sys_user',
              status: 'active',
              departmentIds: [],
            },
            {
              id: 'm2',
              userId: 'u2',
              email: 'bob@example.com',
              phone: null,
              name: 'Bob',
              avatarUrl: null,
              bio: null,
              sysRole: 'sys_user',
              status: 'active',
              departmentIds: [],
            },
          ],
          nextCursor: null,
        },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/ns1/acl',
        body: { public_scope: 'custom', manager_ids: ['m1'], scope_ids: ['m2'] },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/namespaces/ns1/acl',
        body: { public_scope: 'custom', manager_ids: ['m1'], scope_ids: ['m2'] },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/documents?namespace_id=ns1'),
        body: {
          items: [
            {
              id: 'doc1',
              namespace_id: 'ns1',
              source_id: null,
              title: '合同.pdf',
              mime_type: 'application/pdf',
              current_version_id: 1,
              status: 'active',
              created_at: '2026-12-20T00:00:00.000Z',
            },
          ],
          next_cursor: null,
        },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/documents/doc1/acl',
        body: { scope: 'custom', bans: ['m2'], allows: [] },
      },
      {
        method: 'PUT',
        match: (url) => url === '/v3/documents/doc1/acl',
        body: { scope: 'custom', bans: ['m2'], allows: [] },
      },
    ])
    const root = await render(
      '/namespaces/ns1/acl',
      '/namespaces/:id/acl',
      createElement(AclPage),
    )
    expect(root.textContent).toContain('Alice')
    const saveNamespace = buttonByText(root, '保存命名空间权限')
    expect(saveNamespace).toBeDefined()
    await click(saveNamespace!)
    const putNamespace = calls.find(
      (call) => call.url === '/v3/namespaces/ns1/acl' && call.init.method === 'PUT',
    )
    expect(putNamespace?.init.body).toBe(
      JSON.stringify({ public_scope: 'custom', manager_ids: ['m1'], scope_ids: ['m2'] }),
    )

    const docTab = Array.from(root.querySelectorAll('.ant-tabs-tab')).find((tab) =>
      tab.textContent?.includes('文档黑名单'),
    )
    expect(docTab).toBeDefined()
    await click(docTab!)
    expect(calls.some((call) => call.url === '/v3/documents/doc1/acl')).toBe(true)
    const saveDocument = buttonByText(root, '保存文档黑名单')
    expect(saveDocument).toBeDefined()
    await click(saveDocument!)
    const putDocument = calls.find(
      (call) => call.url === '/v3/documents/doc1/acl' && call.init.method === 'PUT',
    )
    expect(putDocument?.init.body).toBe(JSON.stringify({ bans: ['m2'] }))
  })

  it('blocks audit access for non sys_admin without requesting data', async () => {
    const calls = stubFetch([])
    const root = await render('/admin/audit', '/admin/audit', createElement(AuditPage))
    expect(calls).toHaveLength(0)
    expect(root.textContent).toContain('没有权限')
  })

  it('queries audit logs, writes filters to the URL and exports CSV', async () => {
    setupUser('sys_admin')
    const createObjectURL = vi.fn(() => 'blob:audit')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL
        static revokeObjectURL = revokeObjectURL
      },
    )
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/audit-logs?'),
        body: {
          items: [
            {
              id: '11',
              org_id: '7',
              dept_id: null,
              namespace_id: '3',
              actor_id: '5',
              action: 'document.delete',
              resource_type: 'document',
              resource_id: '9',
              before: { status: 'active' },
              after: { email: 'alice@example.com' },
              decision: null,
              trace_id: 'trace-1',
              created_at: '2026-12-18T01:00:00.000Z',
            },
          ],
          next_cursor: null,
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/audit-logs/export?'),
        body: {},
      },
    ])
    const root = await render(
      '/admin/audit?action=document.delete',
      '/admin/audit',
      createElement(AuditPage),
    )
    expect(calls[0]?.url).toContain('action=document.delete')
    expect(root.textContent).toContain('document.delete')
    expect(root.textContent).toContain('document')

    const actionInput = root.querySelector<HTMLInputElement>(
      'input[aria-label="操作"]',
    )
    expect(actionInput).not.toBeNull()
    await act(() => {
      setNativeValue(actionInput!, 'namespace.updated')
    })
    const query = buttonByText(root, '查询')
    expect(query).toBeDefined()
    await click(query!)
    expect(locationText()).toContain('action=namespace.updated')
    expect(calls.some((call) => call.url.includes('action=namespace.updated'))).toBe(true)

    const exportButton = buttonByText(root, '导出 CSV')
    expect(exportButton).toBeDefined()
    await click(exportButton!)
    expect(calls.some((call) => call.url.includes('/v3/audit-logs/export?'))).toBe(true)
    expect(createObjectURL).toHaveBeenCalled()
  })
})
