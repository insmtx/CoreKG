import type {
  ChatAskResponse,
  ChatMessageListResponse,
  ChatMessageResponse,
  ChatProjectResponse,
  ChatReferenceResponse,
  ChatSessionCreateRequest,
  ChatSessionListResponse,
  ChatSessionResponse,
} from '@corekg/contracts'
import { HttpError, queryOf, rest, streamingRequest } from '../client'

const enc = encodeURIComponent

export function listChatSessions(
  query: {
    namespace_id?: string
    project_id?: string
    mode?: string
    cursor?: string
    limit?: number
  } = {},
): Promise<ChatSessionListResponse> {
  return rest(
    'GET',
    `/v3/chat/sessions${queryOf({
      namespace_id: query.namespace_id,
      project_id: query.project_id,
      mode: query.mode,
      cursor: query.cursor,
      limit: query.limit,
    })}`,
  )
}

export function createChatSession(
  input: ChatSessionCreateRequest,
): Promise<ChatSessionResponse> {
  return rest('POST', '/v3/chat/sessions', input)
}

export function listChatMessages(
  sessionId: string,
  limit?: number,
): Promise<ChatMessageListResponse> {
  return rest(
    'GET',
    `/v3/chat/sessions/${enc(sessionId)}/messages${queryOf({ limit })}`,
  )
}

export function askChatMessage(
  sessionId: string,
  question: string,
  options: { mode?: string } = {},
): Promise<ChatAskResponse> {
  return rest('POST', `/v3/chat/sessions/${enc(sessionId)}/messages`, {
    question,
    stream: false,
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  })
}

export interface ChatStreamOptions {
  mode?: string
  signal?: AbortSignal
  onDelta?: (content: string) => void
  onReferences?: (references: ChatReferenceResponse[]) => void
}

interface SseEvent {
  event: string
  data: Record<string, unknown>
}

function nextSseBoundary(buffer: string): { index: number; length: number } | null {
  const lf = buffer.indexOf('\n\n')
  const crlf = buffer.indexOf('\r\n\r\n')
  if (lf === -1 && crlf === -1) return null
  if (crlf !== -1 && (lf === -1 || crlf < lf)) {
    return { index: crlf, length: 4 }
  }
  return { index: lf, length: 2 }
}

function parseSseBlock(block: string): SseEvent | null {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim())
    }
  }
  if (dataLines.length === 0) return null
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) as Record<string, unknown> }
  } catch {
    return null
  }
}

/** Streams one chat turn (SSE); falls back to a plain JSON response for stubs/older servers. */
export async function askChatMessageStream(
  sessionId: string,
  question: string,
  options: ChatStreamOptions = {},
): Promise<ChatAskResponse> {
  const response = await streamingRequest(
    `/v3/chat/sessions/${enc(sessionId)}/messages`,
    {
      question,
      stream: true,
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    },
    options.signal,
  )
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('text/event-stream')) {
    return (await response.json()) as ChatAskResponse
  }
  const reader = response.body?.getReader()
  if (reader === undefined) {
    throw new Error('chat stream has no body')
  }
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let messagePublicId = ''
  let status: ChatMessageResponse['status'] = 'completed'
  let references: ChatReferenceResponse[] = []
  let degraded: string[] = []
  let usage = { in: 0, out: 0 }
  const handle = (event: SseEvent): void => {
    switch (event.event) {
      case 'message':
        if (typeof event.data.message_public_id === 'string') {
          messagePublicId = event.data.message_public_id
        }
        break
      case 'delta': {
        const delta = typeof event.data.content === 'string' ? event.data.content : ''
        content += delta
        if (delta !== '') options.onDelta?.(delta)
        break
      }
      case 'references': {
        const items = Array.isArray(event.data.items)
          ? (event.data.items as ChatReferenceResponse[])
          : []
        references = items
        options.onReferences?.(items)
        break
      }
      case 'done': {
        if (typeof event.data.message_public_id === 'string' && event.data.message_public_id !== '') {
          messagePublicId = event.data.message_public_id
        }
        if (
          event.data.status === 'completed' ||
          event.data.status === 'aborted' ||
          event.data.status === 'failed' ||
          event.data.status === 'streaming'
        ) {
          status = event.data.status
        }
        if (Array.isArray(event.data.degraded)) {
          degraded = event.data.degraded.filter((item): item is string => typeof item === 'string')
        }
        if (typeof event.data.usage === 'object' && event.data.usage !== null) {
          const raw = event.data.usage as { in?: unknown; out?: unknown }
          usage = {
            in: typeof raw.in === 'number' ? raw.in : 0,
            out: typeof raw.out === 'number' ? raw.out : 0,
          }
        }
        break
      }
      case 'error': {
        const code = typeof event.data.code === 'string' ? event.data.code : 'chat_error'
        const message =
          typeof event.data.message === 'string' ? event.data.message : 'chat stream failed'
        throw new HttpError(400, code, message)
      }
    }
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = nextSseBoundary(buffer)
      while (boundary !== null) {
        const block = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary.length)
        const event = parseSseBlock(block)
        if (event !== null) handle(event)
        boundary = nextSseBoundary(buffer)
      }
    }
    if (buffer.trim() !== '') {
      const event = parseSseBlock(buffer)
      if (event !== null) handle(event)
    }
  } catch (caught) {
    if (options.signal?.aborted === true) {
      status = 'aborted'
    } else {
      throw caught
    }
  }
  const now = new Date().toISOString()
  const mode = options.mode ?? 'direct'
  const userMessage: ChatMessageResponse = {
    public_id: `local-user-${Date.now()}`,
    role: 'user',
    content: question,
    status: 'completed',
    mode,
    references: [],
    degraded: [],
    tokens_in: 0,
    tokens_out: 0,
    error: '',
    created_at: now,
  }
  const assistantMessage: ChatMessageResponse = {
    public_id: messagePublicId === '' ? `local-assistant-${Date.now()}` : messagePublicId,
    role: 'assistant',
    content,
    status,
    mode,
    references,
    degraded,
    tokens_in: usage.in,
    tokens_out: usage.out,
    error: '',
    created_at: now,
  }
  return {
    user_message: userMessage,
    message: assistantMessage,
    references,
    degraded,
    usage,
    trace_id: '',
  }
}

export function deleteChatSession(id: string): Promise<void> {
  return rest('DELETE', `/v3/chat/sessions/${enc(id)}`)
}

export function renameChatSession(id: string, title: string): Promise<ChatSessionResponse> {
  return rest('PATCH', `/v3/chat/sessions/${enc(id)}`, { title })
}

export function getChatProject(id: string): Promise<ChatProjectResponse> {
  return rest('GET', `/v3/chat/projects/${enc(id)}`)
}
