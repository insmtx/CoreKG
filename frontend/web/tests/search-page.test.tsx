import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SearchPage } from '../src/v3/pages/namespace/SearchPage'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { useNamespacePluginsStore } from '../src/v3/namespace/plugins'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import useLocalStore from '../src/stores/local'
import { initTestI18n } from './i18n'

type Call = { url: string; init: RequestInit }

function json(status: number, body?: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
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

function stubMatchMedia(narrow = false) {
  const getComputedStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getComputedStyle(element))
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: narrow && query.includes('1024px'),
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

async function render(path = '/namespaces/ns1/search', options: { narrow?: boolean } = {}) {
  stubMatchMedia(options.narrow ?? false)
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
                path: '/namespaces/:id/search',
                element: createElement(
                  'div',
                  null,
                  createElement(SearchPage),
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

async function setInput(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  await act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

function tabByText(root: ParentNode, text: string): HTMLElement {
  const tab = Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]')).find(
    (item) => item.textContent?.trim() === text,
  )
  expect(tab).toBeDefined()
  return tab!
}

const retrievalItem = (overrides: Record<string, unknown> = {}) => ({
  kind: 'passage',
  passage_public_id: 'pass1',
  document_public_id: 'doc1',
  document_version_public_id: 'ver1',
  namespace_id: 'ns1',
  content: '命中内容',
  content_type: 'text',
  page_start: 4,
  page_end: 5,
  scores: { recall: 0.5, rerank: 0.8, final: 0.8 },
  evidence: [{ public_id: 'e1', type: 'chunk', page: 4, block_id: 'b1' }],
  ...overrides,
})

const chatMessage = (
  publicId: string,
  role: 'user' | 'assistant',
  content: string,
  overrides: Record<string, unknown> = {},
) => ({
  public_id: publicId,
  role,
  content,
  status: 'completed',
  mode: 'forest',
  references: [],
  degraded: [],
  tokens_in: 0,
  tokens_out: 0,
  error: '',
  created_at: '2026-12-17T10:00:00.000Z',
  ...overrides,
})

const session = (publicId: string, title: string) => ({
  public_id: publicId,
  namespace_id: 'ns1',
  mode: 'forest',
  title,
  created_at: '2026-12-17T09:00:00.000Z',
  updated_at: '2026-12-17T10:00:00.000Z',
})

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

describe('SearchPage', () => {
  it('queries retrieval restricted to the namespace and renders results, titles, degraded and links', async () => {
    const calls = stubFetch((url, init) => {
      if (url === '/v3/retrieval/query' && init.method === 'POST') {
        return json(200, {
          mode: 'fast',
          degraded: ['rerank_unavailable', 'custom_reason'],
          took_ms: 12,
          trace_id: 't1',
          items: [retrievalItem()],
        })
      }
      if (url === '/v3/documents/doc1' && init.method === 'GET') {
        return json(200, {
          document: { id: 'doc1', title: '年度预算.pdf' },
          versions: [],
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=search&q=预算')
    const retrieval = calls.find((call) => call.url === '/v3/retrieval/query')
    expect(retrieval).toBeDefined()
    expect(JSON.parse(String(retrieval?.init.body))).toEqual({
      namespace_id: 'ns1',
      query: '预算',
      top_k: 20,
    })
    expect(container.textContent).toContain('年度预算.pdf')
    expect(container.textContent).toContain('命中内容')
    expect(container.textContent).toContain('第 4–5 页')
    expect(container.textContent).toContain('0.80')
    expect(container.textContent).toContain('重排服务不可用')
    expect(container.textContent).toContain('custom_reason')
    expect(container.textContent).toContain('chunk')
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href^="/namespaces/ns1/docs?"]',
    )
    expect(link?.textContent).toBe('年度预算.pdf')
    const href = link?.getAttribute('href') ?? ''
    const query = new URLSearchParams(href.split('?')[1] ?? '')
    expect(query.get('doc')).toBe('doc1')
    expect(query.get('version')).toBe('ver1')
    expect(query.get('passage')).toBe('pass1')
    expect(query.get('block')).toBe('b1')
    expect(query.get('page')).toBe('4')
  }, 15000)

  it('ignores stale retrieval responses when a newer query resolves first', async () => {
    let resolveFirst: ((response: Response) => void) | null = null
    stubFetch((url, init) => {
      if (url === '/v3/retrieval/query' && init.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { query: string }
        if (body.query === 'first') {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve
          })
        }
        return json(200, {
          mode: 'fast',
          degraded: [],
          took_ms: 1,
          trace_id: 't2',
          items: [retrievalItem({ passage_public_id: 'p2', content: '第二个结果' })],
        })
      }
      if (url === '/v3/documents/doc1') {
        return json(200, { document: { id: 'doc1', title: '文档一' }, versions: [] })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=search&q=first')
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="检索关键词"]',
    )!
    await setInput(input, 'second')
    await click(buttonByText(container, '检索')!)
    expect(container.textContent).toContain('第二个结果')
    expect(resolveFirst).not.toBeNull()
    await act(() => {
      resolveFirst?.(
        json(200, {
          mode: 'fast',
          degraded: [],
          took_ms: 1,
          trace_id: 't1',
          items: [retrievalItem({ content: '过期结果' })],
        }),
      )
    })
    await flush()
    expect(container.textContent).toContain('第二个结果')
    expect(container.textContent).not.toContain('过期结果')
    expect(locationText()).toBe('/namespaces/ns1/search?tab=search&q=second')
  }, 15000)

  it('shows retrieval error with retry and then the empty state', async () => {
    let attempts = 0
    stubFetch((url, init) => {
      if (url === '/v3/retrieval/query' && init.method === 'POST') {
        attempts += 1
        if (attempts === 1) {
          return json(500, { code: 'internal', message: '检索服务异常' })
        }
        return json(200, {
          mode: 'fast',
          degraded: [],
          took_ms: 1,
          trace_id: 't',
          items: [],
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=search&q=失败')
    expect(container.textContent).toContain('检索失败：检索服务异常')
    await click(buttonByText(container, '重试')!)
    expect(attempts).toBe(2)
    expect(container.textContent).toContain('没有找到相关内容，尝试更换关键词')
  }, 15000)

  it('parses legacy search JSON into q and writes the URL', async () => {
    const calls = stubFetch((url, init) => {
      if (url === '/v3/retrieval/query' && init.method === 'POST') {
        return json(200, {
          mode: 'fast',
          degraded: [],
          took_ms: 1,
          trace_id: 't',
          items: [],
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    await render(`/namespaces/ns1/search?search=${encodeURIComponent(JSON.stringify({ text: '合同' }))}`)
    expect(locationText()).toBe('/namespaces/ns1/search?tab=search&q=%E5%90%88%E5%90%8C')
    const retrieval = calls.find((call) => call.url === '/v3/retrieval/query')
    expect(JSON.parse(String(retrieval?.init.body))).toEqual({
      namespace_id: 'ns1',
      query: '合同',
      top_k: 20,
    })
  }, 15000)

  it('silently ignores invalid legacy search JSON and lands on the default search state', async () => {
    const calls = stubFetch((url, init) => {
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?search=%7Bbad')
    expect(locationText()).toBe('/namespaces/ns1/search?tab=search')
    expect(calls).toHaveLength(0)
    expect(container.textContent).toContain('输入关键词开始检索')
  }, 15000)

  it('prefills the draft and opens the requested session from URL params', async () => {
    stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [session('sess1', '已有会话')], next_cursor: null })
      }
      if (url === '/v3/chat/sessions/sess1/messages?limit=50' && init.method === 'GET') {
        return json(200, {
          items: [chatMessage('m1', 'user', '之前的问题')],
          next_cursor: null,
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render(
      '/namespaces/ns1/search?tab=ask&draft=继续追问&session=sess1',
    )
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="输入问题"]',
    )!
    expect(textarea.value).toBe('继续追问')
    expect(locationText()).not.toContain('draft=')
    expect(locationText()).not.toContain('session=')
    expect(container.textContent).toContain('之前的问题')
  })

  it('renders historical messages in chronological order with the question above the answer', async () => {
    stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [session('s1', '顺序测试')], next_cursor: null })
      }
      if (url === '/v3/chat/sessions/s1/messages?limit=50' && init.method === 'GET') {
        return json(200, {
          // The API returns newest first; the UI must show question above answer.
          items: [
            chatMessage('m2', 'assistant', '检索结果回答'),
            chatMessage('m1', 'user', '历史问题'),
          ],
          next_cursor: null,
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask&session=s1')
    const nodes = Array.from(container.querySelectorAll('[data-role]'))
    const roles = nodes.map((node) => node.getAttribute('data-role'))
    expect(roles.indexOf('user')).toBeGreaterThanOrEqual(0)
    expect(roles.indexOf('assistant')).toBeGreaterThan(roles.indexOf('user'))
    expect(nodes.find((node) => node.getAttribute('data-role') === 'user')?.textContent).toContain(
      '历史问题',
    )
    expect(
      nodes.find((node) => node.getAttribute('data-role') === 'assistant')?.textContent,
    ).toContain('检索结果回答')
  }, 15000)

  it('loads namespace history, creates a session on send, merges response messages and refreshes sessions', async () => {
    let sessionListCalls = 0
    const calls = stubFetch((url, init) => {
      if (url === '/v3/chat/sessions?namespace_id=ns1&mode=forest&limit=50' && init.method === 'GET') {
        sessionListCalls += 1
        return json(200, { items: [session('s_old', '已有会话')], next_cursor: null })
      }
      if (url === '/v3/chat/sessions' && init.method === 'POST') {
        return json(200, session('s_new', '第一问'))
      }
      if (url === '/v3/chat/sessions/s_new/messages' && init.method === 'POST') {
        const answer = chatMessage('m2', 'assistant', '回答内容 [1]', {
          references: [
            {
              kind: 'passage',
              ref_public_id: 'r1',
              type: 'doc',
              document_public_id: 'doc9',
              page: 2,
              block_id: 'b1',
              heading_path: ['第二部分', '一、动力猫道'],
              quote: '原文摘录：动力猫道适应钻台高度 13.7 m。',
            },
          ],
        })
        return json(200, {
          user_message: chatMessage('m1', 'user', '第一问'),
          message: answer,
          references: answer.references,
          degraded: [],
          usage: { in: 1, out: 1 },
          trace_id: 't',
        })
      }
      if (url === '/v3/retrieval/query') {
        throw new Error('unexpected retrieval on ask tab')
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask')
    expect(container.textContent).toContain('已有会话')
    expect(container.textContent).toContain('回答仅基于当前命名空间的已启用内容')
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="输入问题"]',
    )!
    await setInput(textarea, '第一问')
    await click(buttonByText(container, '发送')!)
    const createCall = calls.find(
      (call) => call.url === '/v3/chat/sessions' && call.init.method === 'POST',
    )
    expect(JSON.parse(String(createCall?.init.body))).toEqual({
      namespace_id: 'ns1',
      mode: 'forest',
      title: '第一问',
    })
    const askCall = calls.find(
      (call) => call.url === '/v3/chat/sessions/s_new/messages' && call.init.method === 'POST',
    )
    expect(JSON.parse(String(askCall?.init.body))).toEqual({
      question: '第一问',
      stream: true,
      mode: 'forest',
    })
    expect(container.textContent).toContain('回答内容')
    expect(container.textContent).toContain('第一问')
    expect(container.textContent).toContain('引用文档')
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href^="/namespaces/ns1/docs?doc=doc9"]',
    )
    expect(link).not.toBeNull()
    expect(link?.getAttribute('href')).toContain('page=2')
    expect(link?.getAttribute('href')).toContain('block=b1')
    const citation = container.querySelector<HTMLElement>('[data-citation-index="1"]')
    expect(citation).not.toBeNull()
    await click(citation!)
    expect(document.body.textContent).toContain('原文摘录：动力猫道适应钻台高度 13.7 m。')
    expect(textarea.value).toBe('')
    expect(sessionListCalls).toBeGreaterThanOrEqual(2)
    expect(
      calls.some(
        (call) =>
          call.url.includes('/messages') && call.init.method === 'GET',
      ),
    ).toBe(false)
  }, 15000)

  it('keeps qa_pair references in place so inline citations keep their original indexes', async () => {
    stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [session('s1', '混合引用')], next_cursor: null })
      }
      if (url === '/v3/chat/sessions/s1/messages?limit=50' && init.method === 'GET') {
        return json(200, {
          items: [
            chatMessage('m1', 'assistant', '回答 [1][2] `arr[0]` [2024]', {
              references: [
                {
                  kind: 'qa',
                  ref_public_id: 'qa1',
                  type: 'qa_pair',
                  page: null,
                  block_id: '',
                  quote: '标准问答对原文答案',
                  source_document_public_id: 'doc32',
                  source_sheet_public_id: 'sheet128',
                  source_row: 5,
                },
                {
                  kind: 'passage',
                  ref_public_id: 'doc1',
                  type: 'doc',
                  document_public_id: 'doc9',
                  page: 2,
                  block_id: 'b1',
                  quote: '文档原文摘录',
                },
              ],
            }),
          ],
          next_cursor: null,
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask&session=s1')
    const qaCitation = container.querySelector<HTMLElement>('[data-citation-index="1"]')
    const docCitation = container.querySelector<HTMLElement>('[data-citation-index="2"]')
    expect(qaCitation).not.toBeNull()
    expect(docCitation).not.toBeNull()
    await click(qaCitation!)
    expect(document.body.textContent).toContain('标准问答对原文答案')
    expect(
      document.body.querySelector(
        'a[href^="/namespaces/ns1/excel?document=doc32&sheet=sheet128&row=5"]',
      ),
    ).not.toBeNull()
    expect(
      container.querySelector('a[href^="/namespaces/ns1/docs?doc=doc9"]'),
    ).not.toBeNull()
    expect(container.querySelector('code')?.textContent).toBe('arr[0]')
    expect(container.querySelector('[data-citation-index="2024"]')).toBeNull()
    expect(container.textContent).toContain('[2024]')
  }, 15000)

  it('keeps the partial answer in the conversation when generation is stopped', async () => {
    const encoder = new TextEncoder()
    let messageFetches = 0
    stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      if (url === '/v3/chat/sessions' && init.method === 'POST') {
        return json(200, session('s_new', '停止测试'))
      }
      if (url === '/v3/chat/sessions/s_new/messages' && init.method === 'GET') {
        messageFetches += 1
        return json(200, {
          items: [chatMessage('old1', 'assistant', '旧消息')],
          next_cursor: null,
        })
      }
      if (url === '/v3/chat/sessions/s_new/messages' && init.method === 'POST') {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: message\ndata: {"message_public_id":"m_a","role":"assistant"}\n\n',
              ),
            )
            controller.enqueue(
              encoder.encode('event: delta\ndata: {"content":"半截回答"}\n\n'),
            )
            init.signal?.addEventListener('abort', () => {
              try {
                controller.error(new DOMException('Aborted', 'AbortError'))
              } catch {
                // stream already closed
              }
            })
          },
        })
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask')
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="输入问题"]',
    )!
    await setInput(textarea, '会被停止的问题')
    await click(buttonByText(container, '发送')!)
    expect(container.textContent).toContain('半截回答')
    await click(buttonByText(container, '停止')!)
    expect(container.textContent).toContain('半截回答')
    expect(container.textContent).not.toContain('提问失败')
    expect(container.textContent).not.toContain('旧消息')
    expect(messageFetches).toBe(0)
    expect(container.querySelector('[data-role="assistant"]')?.textContent).toContain('半截回答')
  }, 15000)

  it('keeps the local aborted turn when the server has not persisted the current turn yet', async () => {
    const calls = stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      if (url === '/v3/chat/sessions' && init.method === 'POST') {
        return json(200, session('s_new', '停止测试'))
      }
      if (url === '/v3/chat/sessions/s_new/messages' && init.method === 'POST') {
        return new Promise<Response>((_, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'))
          if (init.signal?.aborted) {
            abort()
            return
          }
          init.signal?.addEventListener('abort', abort, { once: true })
        })
      }
      if (url === '/v3/chat/sessions/s_new/messages?limit=50' && init.method === 'GET') {
        return json(200, {
          items: [chatMessage('old', 'assistant', '旧会话消息')],
          next_cursor: null,
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask')
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="输入问题"]',
    )!
    await setInput(textarea, '会中止的问题')
    await click(buttonByText(container, '发送')!)
    await click(buttonByText(container, '停止')!)
    expect(container.textContent).toContain('会中止的问题')
    expect(container.textContent).not.toContain('旧会话消息')
    expect(container.textContent).not.toContain('提问失败')
    expect(
      calls.some(
        (call) =>
          call.url === '/v3/chat/sessions/s_new/messages?limit=50' &&
          call.init.method === 'GET',
      ),
    ).toBe(true)
  }, 15000)

  it('keeps the draft on send failure and retries the same question without recreating the session', async () => {
    let messageAttempts = 0
    let sessionCreates = 0
    const calls = stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      if (url === '/v3/chat/sessions' && init.method === 'POST') {
        sessionCreates += 1
        return json(200, session('s_new', '失败后重试'))
      }
      if (url === '/v3/chat/sessions/s_new/messages' && init.method === 'POST') {
        messageAttempts += 1
        if (messageAttempts === 1) {
          return json(500, { code: 'model_error', message: '模型超时' })
        }
        const answer = chatMessage('m2', 'assistant', '成功回答')
        return json(200, {
          user_message: chatMessage('m1', 'user', '会失败的问题'),
          message: answer,
          references: [],
          degraded: [],
          usage: { in: 1, out: 1 },
          trace_id: 't',
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask')
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="输入问题"]',
    )!
    await setInput(textarea, '会失败的问题')
    await click(buttonByText(container, '发送')!)
    expect(container.textContent).toContain('提问失败：模型超时')
    expect(textarea.value).toBe('会失败的问题')
    expect(sessionCreates).toBe(1)
    expect(messageAttempts).toBe(1)
    await click(buttonByText(container, '重试')!)
    expect(container.textContent).toContain('成功回答')
    expect(textarea.value).toBe('')
    expect(sessionCreates).toBe(1)
    expect(messageAttempts).toBe(2)
    expect(
      calls.filter(
        (call) => call.url === '/v3/chat/sessions' && call.init.method === 'POST',
      ),
    ).toHaveLength(1)
  }, 15000)

  it('returns to the new session flow when asking a deleted session returns 404', async () => {
    const calls = stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [session('s1', '旧会话')], next_cursor: null })
      }
      if (url === '/v3/chat/sessions/s1/messages?limit=50' && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      if (url === '/v3/chat/sessions/s1/messages' && init.method === 'POST') {
        return json(404, { code: 'not_found', message: '会话不存在' })
      }
      if (url === '/v3/chat/sessions' && init.method === 'POST') {
        return json(200, session('s2', '再问一次'))
      }
      if (url === '/v3/chat/sessions/s2/messages' && init.method === 'POST') {
        const answer = chatMessage('m2', 'assistant', '重新回答')
        return json(200, {
          user_message: chatMessage('m1', 'user', '再问一次'),
          message: answer,
          references: [],
          degraded: [],
          usage: { in: 1, out: 1 },
          trace_id: 't',
        })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask')
    const sessionButton = container.querySelector<HTMLButtonElement>(
      '[data-session-id="s1"] button',
    )!
    await click(sessionButton)
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="输入问题"]',
    )!
    await setInput(textarea, '再问一次')
    await click(buttonByText(container, '发送')!)
    expect(container.textContent).toContain('提问失败：会话不存在')
    await click(buttonByText(container, '重试')!)
    expect(container.textContent).toContain('重新回答')
    expect(
      calls.some(
        (call) => call.url === '/v3/chat/sessions' && call.init.method === 'POST',
      ),
    ).toBe(true)
    expect(
      calls.some(
        (call) =>
          call.url === '/v3/chat/sessions/s2/messages' &&
          call.init.method === 'POST',
      ),
    ).toBe(true)
  }, 15000)

  it('renames and deletes sessions from the history list', async () => {
    let sessions = [session('s1', '旧标题'), session('s2', '')]
    const calls = stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: sessions, next_cursor: null })
      }
      if (url === '/v3/chat/sessions/s1' && init.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { title: string }
        const updated = { ...sessions[0]!, title: body.title }
        sessions = sessions.map((item) =>
          item.public_id === 's1' ? updated : item,
        )
        return json(200, updated)
      }
      if (url === '/v3/chat/sessions/s1' && init.method === 'DELETE') {
        sessions = sessions.filter((item) => item.public_id !== 's1')
        return json(204)
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask')
    expect(container.textContent).toContain('旧标题')
    expect(container.textContent).toContain('未命名会话')

    const firstItem = container.querySelector<HTMLElement>('[data-session-id="s1"]')!
    const renameButton = Array.from(firstItem.querySelectorAll('button')).find(
      (button) => button.textContent?.replace(/\s+/g, '') === '重命名',
    )!
    await click(renameButton)
    const modal = document.body.querySelector('.ant-modal-content')!
    const titleInput = modal.querySelector<HTMLInputElement>('input[aria-label="会话标题"]')!
    await setInput(titleInput, '新标题')
    await click(buttonByText(modal, '保存')!)
    const patch = calls.find((call) => call.init.method === 'PATCH')
    expect(JSON.parse(String(patch?.init.body))).toEqual({ title: '新标题' })
    expect(document.body.querySelector('.ant-modal-content')).toBeNull()
    expect(container.textContent).toContain('新标题')

    const updatedItem = container.querySelector<HTMLElement>('[data-session-id="s1"]')!
    const deleteButton = Array.from(updatedItem.querySelectorAll('button')).find(
      (button) => button.textContent?.replace(/\s+/g, '') === '删除',
    )!
    await click(deleteButton)
    const pop = document.body.querySelector('.ant-popconfirm')!
    const confirm = Array.from(pop.querySelectorAll('button')).find(
      (button) => button.textContent?.replace(/\s+/g, '') === '删除',
    )!
    await click(confirm)
    expect(calls.some((call) => call.init.method === 'DELETE')).toBe(true)
    expect(container.textContent).not.toContain('新标题')
  }, 15000)

  it('passes project_id to the session list only when the project belongs to this namespace', async () => {
    const calls = stubFetch((url, init) => {
      if (url === '/v3/chat/projects/p1' && init.method === 'GET') {
        return json(200, {
          public_id: 'p1',
          name: '项目',
          namespace_id: 'ns1',
          created_at: '2026-12-17T09:00:00.000Z',
          updated_at: '2026-12-17T10:00:00.000Z',
        })
      }
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    await render('/namespaces/ns1/search?tab=ask&project=p1')
    expect(
      calls.some(
        (call) =>
          call.url === '/v3/chat/sessions?namespace_id=ns1&project_id=p1&mode=forest&limit=50',
      ),
    ).toBe(true)
  }, 15000)

  it('does not pass project_id when the project belongs to another namespace or is missing', async () => {
    const calls = stubFetch((url, init) => {
      if (url === '/v3/chat/projects/p2' && init.method === 'GET') {
        return json(200, {
          public_id: 'p2',
          name: '别的项目',
          namespace_id: 'ns2',
          created_at: '2026-12-17T09:00:00.000Z',
          updated_at: '2026-12-17T10:00:00.000Z',
        })
      }
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    await render('/namespaces/ns1/search?tab=ask&project=p2')
    const sessionCall = calls.find((call) => call.url.startsWith('/v3/chat/sessions?'))
    expect(sessionCall?.url).toBe('/v3/chat/sessions?namespace_id=ns1&mode=forest&limit=50')
  }, 15000)

  it('moves history into a drawer on narrow screens', async () => {
    stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [session('s1', '窄屏会话')], next_cursor: null })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask', { narrow: true })
    expect(container.querySelector('aside')).toBeNull()
    const open = buttonByText(container, '历史会话')
    expect(open).toBeDefined()
    await click(open!)
    expect(document.body.querySelector('.ant-drawer-content')?.textContent).toContain(
      '窄屏会话',
    )
  }, 15000)

  it('shows a read-only notice and blocks asking when chat.qa is disabled', async () => {
    useNamespacePluginsStore.setState({
      entries: {
        ns1: {
          items: [
            {
              key: 'chat.qa',
              name: 'chat.qa',
              version: '1.0.0',
              kinds: ['capability'],
              enabled: false,
              default_enabled: true,
              config: {},
              config_schema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
              },
              resource_types: [],
            },
          ],
          loading: false,
          loaded: true,
          error: null,
          saving: {},
          configSaving: {},
          rowErrors: {},
        },
      },
    })
    stubFetch((url, init) => {
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=ask')
    expect(container.querySelector('.ant-alert-warning')).not.toBeNull()
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="输入问题"]',
    )!
    expect(textarea.disabled).toBe(true)
    expect(buttonByText(container, '发送')?.disabled).toBe(true)
  }, 15000)

  it('switches tabs through the URL and preserves the search query', async () => {
    const calls = stubFetch((url, init) => {
      if (url === '/v3/retrieval/query' && init.method === 'POST') {
        return json(200, {
          mode: 'fast',
          degraded: [],
          took_ms: 1,
          trace_id: 't',
          items: [],
        })
      }
      if (url.startsWith('/v3/chat/sessions?') && init.method === 'GET') {
        return json(200, { items: [], next_cursor: null })
      }
      throw new Error(`unexpected request: ${init.method} ${url}`)
    })
    const container = await render('/namespaces/ns1/search?tab=search&q=预算')
    await click(tabByText(container, '问答'))
    expect(locationText()).toBe('/namespaces/ns1/search?tab=ask')
    expect(
      calls.some((call) => call.url.startsWith('/v3/chat/sessions?')),
    ).toBe(true)
    await click(tabByText(container, '检索'))
    expect(locationText()).toBe('/namespaces/ns1/search?tab=search&q=%E9%A2%84%E7%AE%97')
    expect(
      calls.filter((call) => call.url === '/v3/retrieval/query').length,
    ).toBeGreaterThanOrEqual(2)
  }, 15000)
})
