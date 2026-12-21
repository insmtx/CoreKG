import type {
  ChatAskResponse,
  ChatMessageListResponse,
  ChatProjectResponse,
  ChatSessionCreateRequest,
  ChatSessionListResponse,
  ChatSessionResponse,
} from '@corekg/contracts'
import { queryOf, rest } from '../client'

const enc = encodeURIComponent

export function listChatSessions(
  query: {
    namespace_id?: string
    project_id?: string
    cursor?: string
    limit?: number
  } = {},
): Promise<ChatSessionListResponse> {
  return rest(
    'GET',
    `/v3/chat/sessions${queryOf({
      namespace_id: query.namespace_id,
      project_id: query.project_id,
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
): Promise<ChatAskResponse> {
  return rest('POST', `/v3/chat/sessions/${enc(sessionId)}/messages`, {
    question,
    stream: false,
  })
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
