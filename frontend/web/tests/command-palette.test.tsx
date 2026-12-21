import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { V3Shell } from '../src/v3/shell/V3Shell'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'
import { initTestI18n } from './i18n'

type Call = { url: string; init: RequestInit }
type Handler = (url: string, init: RequestInit) => Promise<Response> | Response

function json(status: number, body?: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function stubFetch(handler: Handler) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input)
      calls.push({ url, init })
      return handler(url, init)
    }),
  )
  return calls
}

const pluginHandler: Handler = (url) => {
  if (url === '/v3/namespaces/ns1/plugins') return json(200, { items: [] })
  throw new Error(`unexpected request: ${url}`)
}

const withPlugins =
  (handler: Handler): Handler =>
  (url, init) => {
    if (url === '/v3/namespaces/ns1/plugins') return json(200, { items: [] })
    return handler(url, init)
  }

function doc(id: string, title: string, mime = 'application/pdf') {
  return {
    id,
    namespace_id: 'ns1',
    source_id: null,
    title,
    mime_type: mime,
    current_version_id: 1,
    status: 'active',
    created_at: '2026-12-17T00:00:00.000Z',
  }
}

function setup() {
  useNamespaceStore.setState({
    namespaces: [
      {
        id: 'ns1',
        name: '一',
        description: '',
        status: 'active',
        created_at: '2026-12-15T00:00:00.000Z',
        is_admin: true,
      },
      {
        id: 'ns2',
        name: '财务空间',
        description: '',
        status: 'active',
        created_at: '2026-12-15T00:00:00.000Z',
        is_admin: true,
      },
    ],
    currentId: 'ns1',
    loaded: true,
    loading: false,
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
  for (let index = 0; index < 8; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
  await flush()
}

async function renderShell() {
  stubMatchMedia()
  window.innerWidth = 1440
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/namespaces/ns1/overview'] },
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
              createElement(
                Route,
                { path: '/namespaces/:id', element: createElement(V3Shell) },
                createElement(Route, { index: true, element: createElement(LocationProbe) }),
                createElement(Route, {
                  path: 'overview',
                  element: createElement(LocationProbe),
                }),
                createElement(Route, {
                  path: 'docs',
                  element: createElement(LocationProbe),
                }),
                createElement(Route, {
                  path: '*',
                  element: createElement(LocationProbe),
                }),
              ),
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

function paletteInput(): HTMLInputElement | null {
  return document.body.querySelector<HTMLInputElement>(
    '.ant-modal input[placeholder="输入页面、命名空间或文档名称"]',
  )
}

async function openPaletteWithShortcut(
  init: KeyboardEventInit = { key: 'k', ctrlKey: true },
) {
  const event = new KeyboardEvent('keydown', {
    key: 'k',
    ctrlKey: false,
    metaKey: false,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  let dispatched = true
  await act(() => {
    dispatched = window.dispatchEvent(event)
  })
  await flush()
  return { event, dispatched }
}

async function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  await act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

async function keyDown(
  element: Element,
  init: KeyboardEventInit & { isComposing?: boolean; keyCode?: number },
) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, 'isComposing', { value: init.isComposing })
  }
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  }
  await act(() => {
    element.dispatchEvent(event)
  })
  await flush()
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

function docCalls(calls: Call[]) {
  return calls.filter((call) => call.url.startsWith('/v3/documents?'))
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

describe('CommandPalette', () => {
  it('opens with Ctrl+K and Meta+K, prevents default, and ignores composing shortcuts', async () => {
    stubFetch(pluginHandler)
    await renderShell()
    const { event, dispatched } = await openPaletteWithShortcut()
    expect(dispatched).toBe(false)
    expect(event.defaultPrevented).toBe(true)
    expect(paletteInput()).not.toBeNull()

    await act(async () => rootCleanup())
    document.body.innerHTML = ''
    stubFetch(pluginHandler)
    await renderShell()
    await openPaletteWithShortcut({ key: 'k', metaKey: true })
    expect(paletteInput()).not.toBeNull()

    await act(async () => rootCleanup())
    document.body.innerHTML = ''
    stubFetch(pluginHandler)
    await renderShell()
    await openPaletteWithShortcut({ key: 'k', ctrlKey: true, isComposing: true })
    expect(paletteInput()).toBeNull()
  }, 15000)

  it('debounces document search with the current namespace, renders title/secondary and navigates to the document', async () => {
    const calls = stubFetch(
      withPlugins((url, init) => {
        if (url.startsWith('/v3/documents?') && init.method === 'GET') {
          return json(200, {
            items: [doc('doc1', '合同模板.pdf', 'application/pdf')],
            next_cursor: null,
          })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    await renderShell()
    await openPaletteWithShortcut()
    const input = paletteInput()!
    await setInput(input, '合同')
    expect(docCalls(calls)).toHaveLength(0)
    expect(document.body.textContent).toContain('正在搜索文档…')
    await wait(230)
    expect(docCalls(calls)).toHaveLength(1)
    const parsed = new URL(docCalls(calls)[0]!.url, 'http://localhost')
    expect(parsed.pathname).toBe('/v3/documents')
    expect(parsed.searchParams.get('namespace_id')).toBe('ns1')
    expect(parsed.searchParams.get('q')).toBe('合同')
    expect(parsed.searchParams.get('limit')).toBe('8')
    expect(document.body.textContent).toContain('合同模板.pdf')
    expect(document.body.textContent).toContain('doc1 · application/pdf')
    const option = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((item) => item.textContent?.includes('合同模板.pdf'))
    expect(option).toBeDefined()
    await click(option!)
    expect(locationText()).toBe('/namespaces/ns1/docs?doc=doc1')
  }, 15000)

  it('clears document results immediately when the query becomes empty and skips the request', async () => {
    const calls = stubFetch(
      withPlugins((url, init) => {
        if (url.startsWith('/v3/documents?') && init.method === 'GET') {
          return json(200, {
            items: [doc('doc1', '合同模板.pdf')],
            next_cursor: null,
          })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    await renderShell()
    await openPaletteWithShortcut()
    const input = paletteInput()!
    await setInput(input, '合同')
    await wait(230)
    expect(document.body.textContent).toContain('合同模板.pdf')
    expect(docCalls(calls)).toHaveLength(1)
    await setInput(input, '')
    expect(document.body.textContent).not.toContain('合同模板.pdf')
    await wait(230)
    expect(docCalls(calls)).toHaveLength(1)
  }, 15000)

  it('ignores stale document responses', async () => {
    let resolveOld: ((response: Response) => void) | null = null
    stubFetch(
      withPlugins((url, init) => {
        if (url.startsWith('/v3/documents?') && init.method === 'GET') {
          const query = new URL(url, 'http://localhost').searchParams.get('q')
          if (query === '旧') {
            return new Promise<Response>((resolve) => {
              resolveOld = resolve
            })
          }
          return json(200, {
            items: [doc('doc_new', '新文档.pdf')],
            next_cursor: null,
          })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    await renderShell()
    await openPaletteWithShortcut()
    const input = paletteInput()!
    await setInput(input, '旧')
    await wait(230)
    await setInput(input, '新')
    await wait(230)
    expect(document.body.textContent).toContain('新文档.pdf')
    expect(resolveOld).not.toBeNull()
    await act(() => {
      resolveOld?.(
        json(200, {
          items: [doc('doc_old', '旧文档.pdf')],
          next_cursor: null,
        }),
      )
    })
    await flush()
    expect(document.body.textContent).toContain('新文档.pdf')
    expect(document.body.textContent).not.toContain('旧文档.pdf')
  }, 15000)

  it('shows document errors with an immediate retry', async () => {
    let attempts = 0
    const calls = stubFetch(
      withPlugins((url, init) => {
        if (url.startsWith('/v3/documents?') && init.method === 'GET') {
          attempts += 1
          if (attempts === 1) {
            return json(500, { code: 'internal', message: '文档服务异常' })
          }
          return json(200, {
            items: [doc('doc2', '重试文档.pdf')],
            next_cursor: null,
          })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    await renderShell()
    await openPaletteWithShortcut()
    const input = paletteInput()!
    await setInput(input, '合同')
    await wait(230)
    expect(document.body.textContent).toContain('搜索文档失败：文档服务异常')
    const modal = document.body.querySelector('.ant-modal-content')!
    await click(buttonByText(modal, '重试')!)
    await wait(20)
    expect(docCalls(calls)).toHaveLength(2)
    expect(document.body.textContent).toContain('重试文档.pdf')
  }, 15000)

  it('shows loading and no-match states for documents and pages', async () => {
    stubFetch(
      withPlugins((url, init) => {
        if (url.startsWith('/v3/documents?') && init.method === 'GET') {
          return json(200, { items: [], next_cursor: null })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    await renderShell()
    await openPaletteWithShortcut()
    const input = paletteInput()!
    await setInput(input, '不存在的关键词')
    expect(document.body.textContent).toContain('正在搜索文档…')
    await wait(230)
    expect(document.body.textContent).toContain('没有找到匹配项')
    expect(document.body.textContent).toContain('没有匹配的文档')

    await setInput(input, '文档')
    await wait(230)
    expect(document.body.textContent).toContain('没有匹配的文档')
    const pageOption = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((item) => item.textContent?.trim() === '文档')
    expect(pageOption).toBeDefined()
  }, 15000)

  it('supports ArrowDown/ArrowUp/Enter and mouse hover selection', async () => {
    stubFetch(
      withPlugins((url, init) => {
        if (url.startsWith('/v3/documents?') && init.method === 'GET') {
          return json(200, {
            items: [doc('doc1', '文档搜索.pdf')],
            next_cursor: null,
          })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    await renderShell()
    await openPaletteWithShortcut()
    const input = paletteInput()!
    await setInput(input, '文档')
    await wait(230)
    const options = () =>
      Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options().length).toBeGreaterThanOrEqual(2)
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true')
    await keyDown(input, { key: 'ArrowDown' })
    expect(options()[1]?.getAttribute('aria-selected')).toBe('true')
    await keyDown(input, { key: 'ArrowUp' })
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true')
    await keyDown(input, { key: 'ArrowUp' })
    expect(options()[options().length - 1]?.getAttribute('aria-selected')).toBe(
      'true',
    )
    const docOption = options().find((item) =>
      item.textContent?.includes('文档搜索.pdf'),
    )!
    await act(() => {
      docOption.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    await flush()
    expect(docOption.getAttribute('aria-selected')).toBe('true')
    await keyDown(input, { key: 'Enter' })
    expect(locationText()).toBe('/namespaces/ns1/docs?doc=doc1')
  }, 15000)

  it('closes with Escape and ignores Enter while composing', async () => {
    stubFetch(
      withPlugins((url, init) => {
        if (url.startsWith('/v3/documents?') && init.method === 'GET') {
          return json(200, { items: [], next_cursor: null })
        }
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }),
    )
    await renderShell()
    await openPaletteWithShortcut()
    const input = paletteInput()!
    await setInput(input, '文档')
    await keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(locationText()).toBe('/namespaces/ns1/overview')
    expect(paletteInput()).not.toBeNull()
    await keyDown(input, { key: 'Escape' })
    expect(paletteInput()).toBeNull()
  }, 15000)
})

async function rootCleanup() {
  for (const root of roots.splice(0)) {
    root.unmount()
  }
}
