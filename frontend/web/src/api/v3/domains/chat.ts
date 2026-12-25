import type { ChatReferenceResponse } from '@corekg/contracts'
import { rest, streamingRequest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { UnsupportedCommandError } from '../legacy'
import { refOf, resolveRef, textToLegacyStream, toLegacyStream } from '../sse'
import { spaceOf } from './docs'

interface SessionDto {
  public_id: string
  namespace_id: string
  mode: string
  title: string
  created_at: string
  updated_at: string
}

interface ProjectDto {
  public_id: string
  name: string
  namespace_id: string
  created_at: string
  updated_at: string
}

type ForestSpaceDto = Parameters<typeof spaceOf>[0]

interface MessageDto {
  public_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  status: string
  references: ChatReferenceResponse[]
  created_at: string
}

interface SpaceDto {
  id: string
  name: string
}

interface NodeDto {
  id: string
  document_id: string | null
}

interface PendingQuestion {
  sessionPublicId: string
  question: string
  abort?: AbortController
  model?: string
}

interface SessionScope {
  spaces: string[]
  sheets: string[]
  mode: string
}

const pendingQuestions = new Map<number, PendingQuestion>()
const sessionScopes = new Map<number, SessionScope>()

function idOf(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function rawIds(body: any): number[] {
  const listed: unknown[] = Array.isArray(body?.ids) ? body.ids : []
  const all = [...listed, body?.resource_id]
    .map((value) => idOf(value))
    .filter((value) => value > 0)
  return [...new Set(all)]
}

function modeOf(body: any, resourceType: string): string {
  const base = String(body?.base_type ?? '')
  if (base === 'graph_qa' || base === 'graph_search') return 'graph'
  if (base === 'react_excel' || resourceType === 'react_excel_list') return 'excel'
  if (base === 'mysql' || resourceType === 'db_table_list') return 'forest'
  if (base === 'model' || resourceType === 'model') return 'direct'
  return 'forest'
}

async function resolveScope(body: any): Promise<SessionScope> {
  const resourceType = String(body?.resource_type ?? '')
  const ids = rawIds(body)
  const spaces: string[] = []
  const sheets: string[] = []
  const isFile = resourceType === 'file' || resourceType === 'file_list'
  const isExcel = resourceType === 'react_excel_list'

  for (const id of ids) {
    if (isFile) {
      // Legacy chat was per file; V3 chats per space, so lift the file to its space.
      const node = await rest<NodeDto>('GET', `/v3/nodes/${encodeURIComponent(publicIdOf(id))}`).catch(
        () => undefined,
      )
      if (node?.document_id === null || node === undefined) continue
      const document = await rest<{
        document: { namespace_id?: string }
      }>('GET', `/v3/documents/${encodeURIComponent(node.document_id)}`).catch(() => undefined)
      const namespaceId = document?.document.namespace_id
      if (namespaceId !== undefined) spaces.push(namespaceId)
    } else if (isExcel) {
      const document = await rest<{
        document: { namespace_id?: string }
      }>('GET', `/v3/documents/${encodeURIComponent(publicIdOf(id))}`).catch(() => undefined)
      if (document === undefined) {
        spaces.push(publicIdOf(id))
      } else {
        const namespaceId = document.document.namespace_id ?? publicIdOf(id)
        spaces.push(namespaceId)
        sheets.push(publicIdOf(id))
      }
    } else {
      spaces.push(publicIdOf(id))
    }
  }

  return { spaces: [...new Set(spaces)], sheets, mode: modeOf(body, resourceType) }
}

async function titleOf(scope: SessionScope, resourceType: string): Promise<string> {
  const first = scope.spaces[0]
  if (first === undefined) return ''
  const space = await rest<SpaceDto>('GET', `/v3/namespaces/${encodeURIComponent(first)}`).catch(
    () => undefined,
  )
  const name = space?.name ?? ''
  return resourceType === 'file' || resourceType === 'file_list'
    ? `${name}（按空间范围）`
    : name
}

async function newSession(data: any): Promise<{ ID: number; id: number }> {
  const resourceType = String(data?.resource_type ?? '')
  const scope = await resolveScope(data)
  const namespaceId = scope.spaces[0]
  if (namespaceId === undefined) {
    throw new UnsupportedCommandError('chat.NewChatSession: no space scope')
  }
  const session = await rest<SessionDto>('POST', '/v3/chat/sessions', {
    namespace_id: namespaceId,
    mode: scope.mode,
    title: await titleOf(scope, resourceType),
    ...(idOf(data?.project_id) > 0
      ? { project_public_id: publicIdOf(idOf(data.project_id)) }
      : {}),
  })
  const id = numericId(session.public_id)
  sessionScopes.set(id, scope)
  return { ID: id, id }
}

function newQuestion(data: any): { question_id: number } {
  const questionId = numericId(crypto.randomUUID())
  pendingQuestions.set(questionId, {
    sessionPublicId: publicIdOf(idOf(data?.session_id)),
    question: String(data?.question ?? ''),
    ...(data?.model_id === undefined ? {} : { model: String(data.model_id) }),
  })
  return { question_id: questionId }
}

async function questionStream(data: any): Promise<{ body: ReadableStream<Uint8Array> }> {
  const sessionId = idOf(data?.session_id)
  const questionId = idOf(data?.question_id)
  const pending = pendingQuestions.get(questionId)
  if (pending === undefined) {
    throw new Error('question not found')
  }
  const controller = new AbortController()
  pending.abort = controller
  const scope = sessionScopes.get(sessionId)
  const response = await streamingRequest(
    `/v3/chat/sessions/${encodeURIComponent(pending.sessionPublicId)}/messages`,
    {
      question: pending.question,
      stream: true,
      ...(scope !== undefined && scope.sheets.length > 0
        ? { sheet_public_ids: scope.sheets }
        : {}),
    },
    controller.signal,
  )
  return { body: toLegacyStream(response) }
}

function stopChat(data: any): Record<string, never> {
  const questionId = idOf(data?.question_id ?? data?.id)
  pendingQuestions.get(questionId)?.abort?.abort()
  pendingQuestions.delete(questionId)
  return {}
}

/**
 * Legacy code resumed an unfinished answer by question id; V3 finishes answers before it
 * persists them, so the history already holds the text. Return an empty stream
 * to close the dialog instead of failing when an old session is reopened.
 */
async function resumeAnswer(): Promise<{ body: ReadableStream<Uint8Array> }> {
  return { body: textToLegacyStream('') }
}

async function listSessions(data: any): Promise<{ Data: unknown[]; total: number }> {
  const rawProject = data?.project_id
  const projectId = idOf(rawProject)
  const project =
    rawProject === undefined || rawProject === null
      ? undefined
      : projectId > 0
        ? publicIdOf(projectId)
        : 'none'
  const offset = Math.max(idOf(data?.offset), 0)
  const limit = idOf(data?.limit) || 20
  const sessions: SessionDto[] = []
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ limit: '100' })
    if (project !== undefined) query.set('project_id', project)
    if (cursor !== null) query.set('cursor', cursor)
    const body = await rest<{ items: SessionDto[]; next_cursor: string | null }>(
      'GET',
      `/v3/chat/sessions?${query.toString()}`,
    )
    sessions.push(...body.items)
    cursor = body.next_cursor
  } while (cursor !== null && sessions.length < offset + limit)
  return {
    Data: sessions.slice(offset, offset + limit).map((session) => {
      const id = numericId(session.public_id)
      return {
        ID: id,
        id,
        session_id: id,
        name: session.title,
        created_at: session.created_at,
        updated_at: session.updated_at,
      }
    }),
    total: sessions.length,
  }
}

async function moveSession(data: any): Promise<Record<string, never>> {
  const projectId = idOf(data?.subject_id)
  await rest(
    'POST',
    `/v3/chat/sessions/${encodeURIComponent(publicIdOf(sessionIdOf(data)))}/move`,
    {
      project_public_id: projectId > 0 ? publicIdOf(projectId) : null,
    },
  )
  return {}
}

async function createChatProject(data: any): Promise<Record<string, unknown>> {
  let namespaceId =
    typeof data?.namespace_id === 'string' ? data.namespace_id : undefined
  if (namespaceId === undefined) {
    const body = await rest<{ items: SpaceDto[] }>('GET', '/v3/namespaces')
    namespaceId = body.items[0]?.id
  }
  if (namespaceId === undefined) {
    throw new UnsupportedCommandError('forest.CreateProject: no namespace')
  }
  const project = await rest<ProjectDto>('POST', '/v3/chat/projects', {
    name: String(data?.name ?? ''),
    namespace_id: namespaceId,
  })
  const id = numericId(project.public_id)
  return { ID: id, id, name: project.name }
}

async function listChatProjects(data: any): Promise<{ data: unknown[]; total: number }> {
  const body = await rest<{ items: ProjectDto[] }>('GET', '/v3/chat/projects')
  const offset = Math.max(idOf(data?.offset), 0)
  const limit = idOf(data?.limit) || 10
  return {
    data: body.items.slice(offset, offset + limit).map((project) => {
      const id = numericId(project.public_id)
      return { ID: id, id, name: project.name, project_type: 'custom' }
    }),
    total: body.items.length,
  }
}

async function getChatProject(data: any): Promise<Record<string, unknown>> {
  const publicId = publicIdOf(idOf(data?.id))
  const project = await rest<ProjectDto>(
    'GET',
    `/v3/chat/projects/${encodeURIComponent(publicId)}`,
  )
  const space = await rest<ForestSpaceDto>(
    'GET',
    `/v3/namespaces/${encodeURIComponent(project.namespace_id)}`,
  ).catch(() => undefined)
  return {
    ID: numericId(project.public_id),
    id: numericId(project.public_id),
    name: project.name,
    project_type: 'custom',
    forest:
      space === undefined
        ? []
        : [
            {
              id: numericId(space.id),
              name: space.name,
              forest_type: spaceOf(space).forest_type,
            },
          ],
  }
}

async function renameChatProject(data: any): Promise<Record<string, never>> {
  await rest(
    'PATCH',
    `/v3/chat/projects/${encodeURIComponent(publicIdOf(idOf(data?.id)))}`,
    { name: String(data?.name ?? '') },
  )
  return {}
}

async function deleteChatProject(data: any): Promise<Record<string, never>> {
  const move = data?.move_to_free === true ? '?move_to_free=true' : ''
  await rest(
    'DELETE',
    `/v3/chat/projects/${encodeURIComponent(publicIdOf(idOf(data?.id)))}${move}`,
  )
  return {}
}

function sessionIdOf(data: any): number {
  return idOf(data?.id ?? data?.session_id)
}

async function warmReferences(messages: MessageDto[]): Promise<void> {
  const references = messages.flatMap((message) => message.references)
  await Promise.all(references.map((reference) => resolveRef(reference)))
}

async function listMessages(data: any): Promise<{ Data: unknown[]; total: number }> {
  const id = sessionIdOf(data)
  const sessionPublicId = publicIdOf(id)
  const body = await rest<{ items: MessageDto[] }>(
    'GET',
    `/v3/chat/sessions/${encodeURIComponent(sessionPublicId)}/messages?limit=100`,
  )
  const messages = [...body.items].reverse()
  await warmReferences(messages)
  const history: unknown[] = []
  let question: MessageDto | undefined
  for (const message of messages) {
    if (message.role === 'user') {
      question = message
      continue
    }
    if (message.role === 'assistant' && question !== undefined) {
      history.push(historyEntry(id, question, message))
      question = undefined
    }
  }
  if (question !== undefined) {
    history.push(historyEntry(id, question, undefined))
  }
  return { Data: history, total: history.length }
}

function historyEntry(
  sessionId: number,
  question: MessageDto,
  answer: MessageDto | undefined,
): Record<string, unknown> {
  const questionId = numericId(question.public_id)
  return {
    ID: questionId,
    _id: questionId,
    session_id: sessionId,
    created_at: question.created_at,
    question: question.content,
    answer: answer?.content ?? '',
    _source: {
      req_id: String(questionId),
      session_id: sessionId,
      question: question.content,
      answer: answer?.content ?? '',
      query_reference_list: (answer?.references ?? []).map(refOf),
      status: answer?.status ?? 'completed',
      created_at: question.created_at,
    },
  }
}

const sessionMode: Record<string, { resourceType: string; baseType: string }> = {
  excel: { resourceType: 'react_excel_list', baseType: 'react_excel' },
  graph: { resourceType: 'file_list', baseType: 'graph_qa' },
  direct: { resourceType: 'model', baseType: 'model' },
  agent: { resourceType: 'model', baseType: 'model' },
  forest_agent: { resourceType: 'model', baseType: 'model' },
}

async function sessionInfo(data: any): Promise<Record<string, unknown>> {
  const id = sessionIdOf(data)
  const session = await rest<SessionDto>(
    'GET',
    `/v3/chat/sessions/${encodeURIComponent(publicIdOf(id))}`,
  )
  const space = await rest<SpaceDto>(
    'GET',
    `/v3/namespaces/${encodeURIComponent(session.namespace_id)}`,
  ).catch(() => undefined)
  const names =
    space === undefined ? [] : [{ id: numericId(space.id), name: space.name }]
  const mapped = sessionMode[session.mode] ?? {
    resourceType: 'file_list',
    baseType: 'standard',
  }
  return {
    ID: id,
    id,
    session_id: id,
    name: session.title,
    title: session.title,
    model_id: 0,
    model_name: '',
    resource_type: mapped.resourceType,
    mode: mapped.baseType,
    base_type: mapped.baseType,
    prompt_mode: '',
    external_token_id_list: [],
    forest_names: names,
    file_names: names,
    excel_names: mapped.resourceType === 'react_excel_list' ? names : [],
    excel_sheet_names: mapped.resourceType === 'react_excel_list' ? names : [],
    db_names: [],
    db_table_names: [],
    created_at: session.created_at,
    updated_at: session.updated_at,
  }
}

async function renameSession(data: any): Promise<Record<string, never>> {
  const id = sessionIdOf(data)
  await rest('PATCH', `/v3/chat/sessions/${encodeURIComponent(publicIdOf(id))}`, {
    title: String(data?.name ?? ''),
  })
  return {}
}

async function removeSession(data: any): Promise<Record<string, never>> {
  const id = sessionIdOf(data)
  await rest('DELETE', `/v3/chat/sessions/${encodeURIComponent(publicIdOf(id))}`)
  return {}
}

const emptyHistory = () => ({ Data: [] })

export const chatCommands = {
  'chat.NewChatSession': newSession,
  'chat.NewChatQuestionStream': newQuestion,
  'chat.ChatQuestionStream': questionStream,
  'chat.ChatGetMessage': resumeAnswer,
  'chat.StopChat': stopChat,
  'chat.ListChatSession': listSessions,
  'chat.MoveSession': moveSession,
  'chat.ListSessionChats': listMessages,
  'chat.GetSessionInfo': sessionInfo,
  'chat.RenameChatSession': renameSession,
  'chat.RemoveChatSession': removeSession,
  'chat.SetTopChatSession': async () => ({}),
  'chat.ListFileQA': emptyHistory,
  'chat.DeleteFileQA': async () => ({}),
  'chat.ListQAPair': emptyHistory,
  'chat.GetFileSession': emptyHistory,
  'forest.CreateProject': createChatProject,
  'forest.ListProjectItem': listChatProjects,
  'forest.GetProjectItem': getChatProject,
  'forest.RenameProject': renameChatProject,
  'forest.DeleteProject': deleteChatProject,
}

export { refOf }
