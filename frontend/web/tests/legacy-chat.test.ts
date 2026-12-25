import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { UnsupportedCommandError } from '../src/api/v3/legacy'
import { numericId, publicIdOf } from '../src/api/v3/legacy-ids'

type Route = {
  method: string
  match: (url: string) => boolean
  body?: unknown
  text?: string
  status?: number
}

function stubFetch(routes: Route[]) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    const route = routes.find(
      (item) => item.method === (init.method ?? 'GET') && item.match(String(url)),
    )
    if (route === undefined) {
      throw new Error(`unexpected request: ${init.method} ${url}`)
    }
    if (route.text !== undefined) {
      return new Response(route.text, {
        status: route.status ?? 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    return new Response(route.status === 204 ? null : JSON.stringify(route.body ?? {}), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fn)
  return { calls, fn }
}

function sseText(...events: Array<[string, unknown]>): string {
  return events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('')
}

const session = (id: string, title = '会话') => ({
  public_id: id,
  namespace_id: 'spc_1',
  mode: 'forest',
  title,
  created_at: '2026-12-04T00:00:00.000Z',
  updated_at: '2026-12-04T00:00:00.000Z',
})

describe('chat commands', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('creates a session from proxy ids and resolves the space name', async () => {
    const namespaceId = numericId('spc_1')
    const { calls } = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/spc_1',
        body: { id: 'spc_1', name: '产品文档', description: '', type: 'team' },
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/chat/sessions',
        body: session('ses_1', '产品文档'),
      },
    ])

    const result = (await send('chat.NewChatSession', {
      ids: [namespaceId],
      resource_type: 'forest',
      base_type: 'standard',
    })) as any

    expect(publicIdOf(result.ID)).toBe('ses_1')
    const post = calls.find((call) => call.init.method === 'POST')!
    expect(JSON.parse(String(post.init.body))).toMatchObject({
      namespace_id: 'spc_1',
      mode: 'forest',
      title: '产品文档',
    })
  })

  it('builds a question id without any network request', async () => {
    const { fn } = stubFetch([])

    const result = (await send('chat.NewChatQuestionStream', {
      session_id: numericId('ses_1'),
      question: '你好',
    })) as any

    expect(typeof result.question_id).toBe('number')
    expect(fn).not.toHaveBeenCalled()
  })

  it('streams an answer and aborts through the stored controller', async () => {
    const sessionId = numericId('ses_1')
    const { question_id } = (await send('chat.NewChatQuestionStream', {
      session_id: sessionId,
      question: '你好',
    })) as any

    const { calls } = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/chat/sessions/ses_1/messages',
        text: sseText(
          ['delta', { content: '你好' }],
          ['done', { message_public_id: 'm2', status: 'completed', usage: {}, degraded: [] }],
        ),
      },
    ])

    const result = (await send('chat.ChatQuestionStream', {
      session_id: sessionId,
      question_id,
    })) as any

    expect(result.body).toBeInstanceOf(ReadableStream)
    const call = calls[0]!
    expect(JSON.parse(String(call.init.body))).toMatchObject({ question: '你好', stream: true })
    expect(call.init.signal?.aborted).toBe(false)

    await send('chat.StopChat', { question_id })
    expect(call.init.signal?.aborted).toBe(true)
  })

  it('lists sessions and messages with the legacy envelopes', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/chat/sessions?'),
        body: { items: [session('ses_2', '历史')], next_cursor: null },
      },
      {
        method: 'GET',
        match: (url) => url === '/v3/chat/sessions/ses_2/messages?limit=100',
        body: {
          items: [
            {
              public_id: 'msg_a',
              role: 'assistant',
              content: '回答',
              status: 'completed',
              mode: 'forest',
              references: [],
              degraded: [],
              tokens_in: 0,
              tokens_out: 0,
              error: '',
              created_at: '2026-12-04T00:01:00.000Z',
            },
            {
              public_id: 'msg_q',
              role: 'user',
              content: '问题',
              status: 'completed',
              mode: 'forest',
              references: [],
              degraded: [],
              tokens_in: 0,
              tokens_out: 0,
              error: '',
              created_at: '2026-12-04T00:00:00.000Z',
            },
          ],
          next_cursor: null,
        },
      },
    ])

    const sessions = (await send('chat.ListChatSession', { project_id: -1 })) as any
    expect(sessions.Data).toHaveLength(1)
    expect(sessions.Data[0].name).toBe('历史')
    expect(publicIdOf(sessions.Data[0].ID)).toBe('ses_2')

    const messages = (await send('chat.ListSessionChats', { id: sessions.Data[0].ID })) as any
    expect(messages.Data).toHaveLength(1)
    expect(messages.Data[0]._source.question).toBe('问题')
    expect(messages.Data[0]._source.answer).toBe('回答')
  })

  it('resumes an old answer with an empty stream instead of failing', async () => {
    const { fn } = stubFetch([])

    const result = (await send('chat.ChatGetMessage', {
      question_id: numericId('msg_q'),
    })) as any

    expect(result.body).toBeInstanceOf(ReadableStream)
    const text = await new Response(result.body).text()
    expect(text.trim().split('\n').at(-1)).toBe('{}')
    expect(fn).not.toHaveBeenCalled()
  })

  it('rejects unknown agent commands', async () => {
    await expect(send('agent.Unknown', {})).rejects.toBeInstanceOf(UnsupportedCommandError)
  })
})

describe('chat projects', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps project CRUD, project forests and session moves', async () => {
    const project = {
      public_id: 'prj_1',
      name: '续费',
      namespace_id: 'spc_1',
      created_at: '2026-12-04T00:00:00.000Z',
      updated_at: '2026-12-04T00:00:00.000Z',
    }
    const { calls } = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces',
        body: { items: [{ id: 'spc_1', name: '产品文档' }] },
      },
      { method: 'POST', match: (url) => url === '/v3/chat/projects', body: project },
      {
        method: 'GET',
        match: (url) => url === '/v3/chat/projects',
        body: { items: [project] },
      },
      { method: 'GET', match: (url) => url === '/v3/chat/projects/prj_1', body: project },
      {
        method: 'GET',
        match: (url) => url === '/v3/namespaces/spc_1',
        body: {
          id: 'spc_1',
          name: '产品文档',
          description: '',
          type: 'team',
          status: 'active',
          data_source_type: 'standard',
          data_source_subtype: 'standard',
          created_at: '2026-12-04T00:00:00.000Z',
        },
      },
      { method: 'PATCH', match: (url) => url === '/v3/chat/projects/prj_1', body: project },
      {
        method: 'DELETE',
        match: (url) => url === '/v3/chat/projects/prj_1?move_to_free=true',
        status: 204,
      },
      { method: 'POST', match: (url) => url === '/v3/chat/sessions/ses_1/move', status: 204 },
    ])

    const created = (await send('forest.CreateProject', { name: '续费' })) as any
    expect(publicIdOf(created.ID)).toBe('prj_1')
    const createCall = calls.find(
      (call) => call.url === '/v3/chat/projects' && call.init.method === 'POST',
    )!
    expect(JSON.parse(String(createCall.init.body))).toEqual({
      name: '续费',
      namespace_id: 'spc_1',
    })

    const listed = (await send('forest.ListProjectItem', {
      limit: 10,
      offset: 0,
    })) as any
    expect(listed.total).toBe(1)
    expect(listed.data[0]).toMatchObject({ id: created.ID, name: '续费' })

    const detail = (await send('forest.GetProjectItem', { id: created.ID })) as any
    expect(detail.name).toBe('续费')
    expect(detail.forest).toEqual([
      { id: numericId('spc_1'), name: '产品文档', forest_type: 'file' },
    ])

    await send('forest.RenameProject', { id: created.ID, name: '续费 2' })
    await send('chat.MoveSession', {
      id: numericId('ses_1'),
      subject_id: created.ID,
    })
    const move = calls.find((call) => call.url === '/v3/chat/sessions/ses_1/move')!
    expect(JSON.parse(String(move.init.body))).toEqual({ project_public_id: 'prj_1' })

    await send('forest.DeleteProject', { id: created.ID, move_to_free: true })
  })
})
