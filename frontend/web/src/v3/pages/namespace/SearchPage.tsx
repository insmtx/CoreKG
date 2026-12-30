import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Drawer,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Skeleton,
  Space,
  Spin,
  Tabs,
  Tag,
  Typography,
} from 'antd'
import {
  DeleteOutlined,
  EditOutlined,
  HistoryOutlined,
  LoadingOutlined,
  PlusOutlined,
  SearchOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons'
import type {
  ChatMessageResponse,
  ChatSessionResponse,
  RetrievalDegradationName,
  RetrievalItemResponse,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { color, fontSize, radius, space } from '../../design/tokens'
import { SearchResultContent } from '../../components/SearchResultContent'
import { MarkdownContent } from '../../components/MarkdownContent'
import { ChatReferences } from '../../components/ChatReferences'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { HttpError } from '@/api/v3/client'
import { getDocument } from '@/api/v3/domains/documents'
import { queryRetrieval } from '@/api/v3/domains/retrieval'
import {
  askChatMessageStream,
  createChatSession,
  deleteChatSession,
  getChatProject,
  listChatMessages,
  listChatSessions,
  renameChatSession,
} from '@/api/v3/domains/chat-v3'

const DEGRADED_REASONS: readonly RetrievalDegradationName[] = [
  'rerank_unavailable',
  'vector_unavailable',
  'es_unavailable',
  'timeout_partial',
  'all_retrievers_failed',
  'mode_fast_fallback',
  'qa_unavailable',
  'graph_unavailable',
  'index_stale_fallback',
]

const GRAPH_KIND_LABEL_KEYS = {
  entity: 'v3.namespace.pages.search.graphKind.entity',
  relation: 'v3.namespace.pages.search.graphKind.relation',
  fact: 'v3.namespace.pages.search.graphKind.fact',
  event: 'v3.namespace.pages.search.graphKind.event',
} as const

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

function hasAbortedTurn(items: ChatMessageResponse[], question: string): boolean {
  const userIndex = items
    .map((item, index) => (item.role === 'user' && item.content === question ? index : -1))
    .filter((index) => index >= 0)
    .at(-1)
  if (userIndex === undefined) return false
  return items
    .slice(userIndex + 1)
    .some((item) => item.role === 'assistant' && item.status === 'aborted')
}

function isRowRangeHeading(headingPath: string[] | undefined): boolean {
  return Array.isArray(headingPath) && headingPath.some((entry) => /^行 \d+/.test(entry))
}

type PassageRetrievalItem = Extract<RetrievalItemResponse, { kind: 'passage' }>
type QaRetrievalItem = Extract<RetrievalItemResponse, { kind: 'qa' }>

function sourceLocationPath(
  namespaceId: string,
  item: PassageRetrievalItem,
  blockId?: string,
  pageOverride?: number | null,
): string {
  const params = new URLSearchParams()
  params.set('doc', item.document_public_id)
  if (item.document_version_public_id !== '') {
    params.set('version', item.document_version_public_id)
  }
  if (item.passage_public_id !== '') {
    params.set('passage', item.passage_public_id)
  }
  const block = blockId ?? item.evidence[0]?.block_id ?? ''
  if (block !== '') params.set('block', block)
  const page = pageOverride ?? item.page_start
  if (page !== null && !isRowRangeHeading(item.heading_path)) {
    params.set('page', String(page))
  }
  return `/namespaces/${encodeURIComponent(namespaceId)}/docs?${params.toString()}`
}


function qaSourceLocationPath(namespaceId: string, item: QaRetrievalItem): string | undefined {
  const documentId = item.source_document_public_id ?? ''
  if (documentId === '') return undefined
  const sheetId = item.source_sheet_public_id ?? ''
  if (sheetId !== '') {
    const params = new URLSearchParams()
    params.set('document', documentId)
    params.set('sheet', sheetId)
    if (item.source_row !== undefined) params.set('row', String(item.source_row))
    return `/namespaces/${encodeURIComponent(namespaceId)}/excel?${params.toString()}`
  }
  const params = new URLSearchParams()
  params.set('doc', documentId)
  return `/namespaces/${encodeURIComponent(namespaceId)}/docs?${params.toString()}`
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

function isNarrowViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(max-width: 1024px)').matches
}

function parseLegacySearch(raw: string): string {
  const parse = (value: string): unknown => {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }
  let parsed = parse(raw)
  if (parsed === null) {
    try {
      parsed = parse(decodeURIComponent(raw))
    } catch {
      parsed = null
    }
  }
  if (parsed !== null && typeof parsed === 'object') {
    const text = (parsed as { text?: unknown }).text
    if (typeof text === 'string') return text.trim()
  }
  return ''
}

export function SearchPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const tab: 'search' | 'ask' = tabParam === 'ask' ? 'ask' : 'search'
  const qParam = searchParams.get('q') ?? ''
  const projectParam = searchParams.get('project') ?? ''
  const draftParam = searchParams.get('draft') ?? ''
  const sessionParam = searchParams.get('session') ?? ''

  const [searchInput, setSearchInput] = useState(qParam)
  const lastSearchQuery = useRef(qParam)
  const [items, setItems] = useState<RetrievalItemResponse[]>([])
  const [degraded, setDegraded] = useState<RetrievalDegradationName[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchToken, setSearchToken] = useState(0)
  const searchSeq = useRef(0)

  const titleCache = useRef<Map<string, string>>(new Map())
  const [titles, setTitles] = useState<Record<string, string>>({})

  const [sessions, setSessions] = useState<ChatSessionResponse[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [sessionsError, setSessionsError] = useState<string | null>(null)
  const [sessionsToken, setSessionsToken] = useState(0)
  const [projectFilter, setProjectFilter] = useState<string | undefined>(undefined)
  const [projectResolved, setProjectResolved] = useState(projectParam === '')

  const [sessionId, setSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessageResponse[]>([])
  const [messagesLoading, setMessagesLoading] = useState(false)
  const [messagesError, setMessagesError] = useState<string | null>(null)
  const [messagesToken, setMessagesToken] = useState(0)
  const skipMessagesFetch = useRef<string | null>(null)

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [askError, setAskError] = useState<{ message: string; question: string } | null>(
    null,
  )

  const [renameTarget, setRenameTarget] = useState<ChatSessionResponse | null>(null)
  const [renameTitle, setRenameTitle] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)

  const [narrow, setNarrow] = useState(() => isNarrowViewport())
  const [historyOpen, setHistoryOpen] = useState(false)
  const [streamingContent, setStreamingContent] = useState('')
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const streamedContentRef = useRef('')
  const endRef = useRef<HTMLDivElement | null>(null)
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const qaPlugin = pluginEntry?.items.find((item) => item.key === 'chat.qa')
  const askDisabled = qaPlugin !== undefined && !qaPlugin.enabled

  useEffect(() => {
    if (!sending) {
      setElapsedSeconds(0)
      return
    }
    setElapsedSeconds(0)
    const timer = window.setInterval(() => {
      setElapsedSeconds((value) => value + 1)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [sending])

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' })
  }, [messages, sending, streamingContent])

  const degradedLabel = (reason: string): string =>
    DEGRADED_REASONS.includes(reason as RetrievalDegradationName)
      ? t(
          `v3.namespace.pages.search.degraded.${reason as RetrievalDegradationName}`,
        )
      : reason

  useEffect(() => {
    const legacy = searchParams.get('search')
    if (legacy === null) return
    const text = parseLegacySearch(legacy)
    const next = new URLSearchParams()
    next.set('tab', 'search')
    if (text !== '') next.set('q', text)
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  useEffect(() => {
    setSearchInput(qParam)
    if (qParam !== '') lastSearchQuery.current = qParam
  }, [qParam])

  useEffect(() => {
    if (tab !== 'ask' || draftParam === '') return
    setDraft(draftParam)
    const next = new URLSearchParams(searchParams)
    next.delete('draft')
    setSearchParams(next, { replace: true })
  }, [draftParam, searchParams, setSearchParams, tab])

  useEffect(() => {
    if (tab !== 'ask' || sessionParam === '' || !sessionsLoaded || sessionsError !== null) {
      return
    }
    const next = new URLSearchParams(searchParams)
    next.delete('session')
    setSearchParams(next, { replace: true })
    setSessionId(
      sessions.some((item) => item.public_id === sessionParam) ? sessionParam : null,
    )
  }, [
    searchParams,
    sessionParam,
    sessions,
    sessionsError,
    sessionsLoaded,
    setSearchParams,
    tab,
  ])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(max-width: 1024px)')
    const onChange = () => setNarrow(query.matches)
    onChange()
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange)
      return () => query.removeEventListener('change', onChange)
    }
    query.addListener(onChange)
    return () => query.removeListener(onChange)
  }, [])

  useEffect(() => {
    if (tab !== 'search' || id === '') return
    const query = qParam.trim()
    const seq = searchSeq.current + 1
    searchSeq.current = seq
    if (query === '') {
      setItems([])
      setDegraded([])
      setSearchError(null)
      setSearchLoading(false)
      return
    }
    let cancelled = false
    setSearchLoading(true)
    setSearchError(null)
    void queryRetrieval({ namespace_id: id, query, top_k: 20 })
      .then((res) => {
        if (cancelled || seq !== searchSeq.current) return
        setItems(res.items)
        setDegraded(res.degraded)
      })
      .catch((caught: unknown) => {
        if (cancelled || seq !== searchSeq.current) return
        setItems([])
        setDegraded([])
        setSearchError(reasonOf(caught, t('v3.namespace.pages.search.unknownError')))
      })
      .finally(() => {
        if (!cancelled && seq === searchSeq.current) setSearchLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, qParam, searchToken, tab, t])

  useEffect(() => {
    const missing = Array.from(
      new Set(
        items
          .flatMap((item) => (item.kind === 'passage' ? [item.document_public_id] : []))
          .filter((docId) => docId !== '' && !titleCache.current.has(docId)),
      ),
    )
    if (missing.length === 0) return
    let cancelled = false
    for (const docId of missing) {
      void getDocument(docId)
        .then((res) => {
          if (cancelled) return
          const title = res.document.title.trim()
          titleCache.current.set(docId, title)
          setTitles((previous) => ({ ...previous, [docId]: title }))
        })
        .catch(() => {
          // Fall back to the short document id when the title cannot be loaded.
        })
    }
    return () => {
      cancelled = true
    }
  }, [items])

  useEffect(() => {
    if (tab !== 'ask' || projectParam === '') {
      setProjectFilter(undefined)
      setProjectResolved(true)
      return
    }
    let cancelled = false
    setProjectResolved(false)
    void getChatProject(projectParam)
      .then((project) => {
        if (cancelled) return
        setProjectFilter(project.namespace_id === id ? projectParam : undefined)
      })
      .catch(() => {
        if (!cancelled) setProjectFilter(undefined)
      })
      .finally(() => {
        if (!cancelled) setProjectResolved(true)
      })
    return () => {
      cancelled = true
    }
  }, [id, projectParam, tab])

  useEffect(() => {
    if (tab !== 'ask' || id === '' || !projectResolved) return
    let cancelled = false
    setSessionsLoading(true)
    setSessionsLoaded(false)
    setSessionsError(null)
    void listChatSessions({
      namespace_id: id,
      mode: 'forest',
      ...(projectFilter === undefined ? {} : { project_id: projectFilter }),
      limit: 50,
    })
      .then((res) => {
        if (!cancelled) setSessions(res.items)
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setSessionsError(reasonOf(caught, t('v3.namespace.pages.search.unknownError')))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setSessionsLoading(false)
          setSessionsLoaded(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [id, projectFilter, projectResolved, sessionsToken, tab, t])

  useEffect(() => {
    if (tab !== 'ask' || sessionId === null) {
      setMessages([])
      setMessagesLoading(false)
      setMessagesError(null)
      return
    }
    if (skipMessagesFetch.current === sessionId) {
      skipMessagesFetch.current = null
      return
    }
    let cancelled = false
    setMessagesLoading(true)
    setMessagesError(null)
    void listChatMessages(sessionId, 50)
      .then((res) => {
        // The API pages backwards (newest first); render turns chronologically.
        if (!cancelled) setMessages([...res.items].reverse())
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setMessagesError(reasonOf(caught, t('v3.namespace.pages.search.unknownError')))
        }
      })
      .finally(() => {
        if (!cancelled) setMessagesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [messagesToken, sessionId, tab, t])

  const submitSearch = () => {
    const trimmed = searchInput.trim()
    if (trimmed === '') return
    const next = new URLSearchParams()
    next.set('tab', 'search')
    next.set('q', trimmed)
    setSearchParams(next)
  }

  const switchTab = (next: string) => {
    const params = new URLSearchParams()
    params.set('tab', next === 'ask' ? 'ask' : 'search')
    if (next === 'ask') {
      if (qParam !== '') lastSearchQuery.current = qParam
      if (projectParam !== '') params.set('project', projectParam)
    } else {
      const query = qParam !== '' ? qParam : lastSearchQuery.current
      if (query !== '') params.set('q', query)
    }
    setSearchParams(params)
  }

  const startNewSession = () => {
    if (sending) return
    setSessionId(null)
    setMessages([])
    setMessagesError(null)
    setAskError(null)
    setHistoryOpen(false)
  }

  const selectSession = (publicId: string) => {
    if (sending) return
    setSessionId(publicId)
    setAskError(null)
    setHistoryOpen(false)
  }

  const sendQuestion = async (questionOverride?: string) => {
    const question = (questionOverride ?? draft).trim()
    if (question === '' || sending || id === '' || askDisabled) return
    setSending(true)
    setAskError(null)
    setPendingQuestion(question)
    setStreamingContent('')
    streamedContentRef.current = ''
    const controller = new AbortController()
    abortRef.current = controller
    let activeSessionId = sessionId
    try {
      if (activeSessionId === null) {
        const created = await createChatSession({
          namespace_id: id,
          mode: 'forest',
          title: question.slice(0, 60),
        })
        activeSessionId = created.public_id
        skipMessagesFetch.current = activeSessionId
        setSessionId(activeSessionId)
      }
      const res = await askChatMessageStream(activeSessionId, question, {
        mode: 'forest',
        signal: controller.signal,
        onDelta: (delta) => {
          streamedContentRef.current += delta
          setStreamingContent(streamedContentRef.current)
        },
      })
      const references =
        res.message.references.length > 0 ? res.message.references : res.references
      setDraft('')
      setMessages((previous) => {
        const base = previous.filter(
          (item) =>
            item.public_id !== res.user_message.public_id &&
            item.public_id !== res.message.public_id,
        )
        return [...base, res.user_message, { ...res.message, references }]
      })
      setSessionsToken((value) => value + 1)
    } catch (caught) {
      if (controller.signal.aborted) {
        const partial = streamedContentRef.current
        const now = new Date().toISOString()
        const localUserId = `local-user-${Date.now()}`
        const localAssistantId = `local-assistant-${Date.now()}`
        setDraft('')
        setMessages((previous) => [
          ...previous,
          {
            public_id: localUserId,
            role: 'user',
            content: question,
            status: 'completed',
            mode: 'forest',
            references: [],
            degraded: [],
            tokens_in: 0,
            tokens_out: 0,
            error: '',
            created_at: now,
          },
          {
            public_id: localAssistantId,
            role: 'assistant',
            content: partial,
            status: 'aborted',
            mode: 'forest',
            references: [],
            degraded: [],
            tokens_in: 0,
            tokens_out: 0,
            error: '',
            created_at: now,
          },
        ])
        if (activeSessionId !== null) {
          // Reconcile with the server-saved aborted message when available.
          void listChatMessages(activeSessionId, 50)
            .then((body) => {
              if (hasAbortedTurn(body.items, question)) {
                setMessages([...body.items].reverse())
              }
            })
            .catch(() => undefined)
        }
        return
      }
      if (caught instanceof HttpError && caught.status === 404) {
        setSessionId(null)
        setMessages([])
      }
      setAskError({
        question,
        message: t('v3.namespace.pages.search.askError', {
          reason: reasonOf(caught, t('v3.namespace.pages.search.unknownError')),
        }),
      })
    } finally {
      abortRef.current = null
      setPendingQuestion(null)
      setStreamingContent('')
      streamedContentRef.current = ''
      setSending(false)
    }
  }

  const stopQuestion = () => {
    abortRef.current?.abort()
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void sendQuestion()
  }

  const openRename = (session: ChatSessionResponse) => {
    setRenameTarget(session)
    setRenameTitle(session.title)
    setRenameError(null)
  }

  const closeRename = () => {
    if (renaming) return
    setRenameTarget(null)
    setRenameError(null)
  }

  const submitRename = async () => {
    if (renameTarget === null || renaming) return
    const trimmed = renameTitle.trim()
    if (trimmed === '') {
      setRenameError(t('v3.namespace.pages.search.titleRequired'))
      return
    }
    setRenaming(true)
    setRenameError(null)
    try {
      const updated = await renameChatSession(renameTarget.public_id, trimmed)
      setSessions((previous) =>
        previous.map((item) =>
          item.public_id === updated.public_id ? updated : item,
        ),
      )
      setSessionsToken((value) => value + 1)
      setRenameTarget(null)
      message.success(t('v3.namespace.pages.search.renameSuccess'))
    } catch (caught) {
      setRenameError(reasonOf(caught, t('v3.namespace.pages.search.unknownError')))
    } finally {
      setRenaming(false)
    }
  }

  const removeSession = async (session: ChatSessionResponse) => {
    try {
      await deleteChatSession(session.public_id)
      setSessions((previous) =>
        previous.filter((item) => item.public_id !== session.public_id),
      )
      if (sessionId === session.public_id) {
        setSessionId(null)
        setMessages([])
        setAskError(null)
      }
      setSessionsToken((value) => value + 1)
      message.success(t('v3.namespace.pages.search.deleteSuccess'))
    } catch (caught) {
      message.error(reasonOf(caught, t('v3.namespace.pages.search.unknownError')))
    }
  }

  const renderSessionList = () => {
    const loading = sessionsLoading || !projectResolved
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: space.sm,
          }}
        >
          <Typography.Text strong>
            {t('v3.namespace.pages.search.historyTitle')}
          </Typography.Text>
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={startNewSession}
            disabled={sending || askDisabled}
          >
            {t('v3.namespace.pages.search.newSession')}
          </Button>
        </div>
        {loading && sessions.length === 0 ? (
          <Skeleton active paragraph={{ rows: 3 }} />
        ) : sessionsError !== null ? (
          <Alert
            type="error"
            showIcon
            message={t('v3.namespace.pages.search.sessionsLoadError', {
              reason: sessionsError,
            })}
            action={
              <Button
                size="small"
                onClick={() => setSessionsToken((value) => value + 1)}
              >
                {t('v3.namespace.pages.search.retry')}
              </Button>
            }
          />
        ) : sessions.length === 0 ? (
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.search.sessionsEmpty')}
          </Typography.Text>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}>
            {sessions.map((session) => {
              const selected = session.public_id === sessionId
              const title =
                session.title.trim() === ''
                  ? t('v3.namespace.pages.search.untitledSession')
                  : session.title
              return (
                <div
                  key={session.public_id}
                  data-session-id={session.public_id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: space.xs,
                    padding: space.sm,
                    border: `1px solid ${selected ? color.primary : color.border}`,
                    borderRadius: radius.control,
                    background: selected ? color.primaryBg : color.bgSurface,
                  }}
                >
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => selectSession(session.public_id)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      textAlign: 'left',
                      cursor: sending ? 'default' : 'pointer',
                      color: color.textPrimary,
                      fontSize: fontSize.body,
                      fontWeight: selected ? 600 : 400,
                    }}
                  >
                    {title}
                  </button>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: space.xs,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Typography.Text type="secondary">
                      {formatTime(session.updated_at)}
                    </Typography.Text>
                    <Space size={0}>
                      <Button
                        size="small"
                        type="link"
                        icon={<EditOutlined />}
                        disabled={sending}
                        onClick={() => openRename(session)}
                      >
                        {t('v3.namespace.pages.search.rename')}
                      </Button>
                      <Popconfirm
                        title={t('v3.namespace.pages.search.deleteConfirm')}
                        okText={t('v3.namespace.pages.search.delete')}
                        cancelText={t('v3.namespace.pages.search.cancel')}
                        onConfirm={() => removeSession(session)}
                      >
                        <Button
                          size="small"
                          type="link"
                          danger
                          icon={<DeleteOutlined />}
                          disabled={sending}
                        >
                          {t('v3.namespace.pages.search.delete')}
                        </Button>
                      </Popconfirm>
                    </Space>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const renderMessage = (item: ChatMessageResponse) => {
    const isUser = item.role === 'user'
    // Keep the original order: [n] markers index into this array by position.
    const references = item.references
    return (
      <div
        key={item.public_id}
        data-role={item.role}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: space.xs,
          alignItems: isUser ? 'flex-end' : 'stretch',
        }}
      >
        <div
          style={{
            maxWidth: isUser ? '85%' : '100%',
            padding: space.sm,
            borderRadius: radius.card,
            border: `1px solid ${color.border}`,
            background: isUser ? color.primaryBg : color.bgPage,
            color: color.textPrimary,
            whiteSpace: isUser ? 'pre-wrap' : 'normal',
          }}
        >
          {isUser ? item.content : (
            <MarkdownContent content={item.content} references={references} namespaceId={id} />
          )}
        </div>
        <Typography.Text type="secondary">{formatTime(item.created_at)}</Typography.Text>
        {item.degraded.length > 0 && (
          <Alert
            type="warning"
            showIcon
            message={item.degraded.map(degradedLabel).join('; ')}
          />
        )}
        {(item.status === 'failed' || item.error !== '') && (
          <Alert
            type="error"
            showIcon
            message={t('v3.namespace.pages.search.messageFailed', {
              reason:
                item.error !== ''
                  ? item.error
                  : t('v3.namespace.pages.search.unknownError'),
            })}
          />
        )}
        {references.length > 0 && (
          <ChatReferences namespaceId={id} references={references} />
        )}
      </div>
    )
  }

  const renderConversation = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
        {messagesLoading ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : messagesError !== null ? (
          <Alert
            type="error"
            showIcon
            message={t('v3.namespace.pages.search.messagesLoadError', {
              reason: messagesError,
            })}
            action={
              <Button
                size="small"
                onClick={() => setMessagesToken((value) => value + 1)}
              >
                {t('v3.namespace.pages.search.retry')}
              </Button>
            }
          />
        ) : messages.length === 0 && !sending ? (
          <Empty description={t('v3.namespace.pages.search.messagesEmptyTitle')}>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: space.sm,
              }}
            >
              <Typography.Text type="secondary">
                {t('v3.namespace.pages.search.explanation')}
              </Typography.Text>
              <Space wrap>
                {[
                  t('v3.namespace.pages.search.suggestion1'),
                  t('v3.namespace.pages.search.suggestion2'),
                  t('v3.namespace.pages.search.suggestion3'),
                ].map((suggestion) => (
                  <Button
                    key={suggestion}
                    size="small"
                    disabled={sending || askDisabled}
                    onClick={() => setDraft(suggestion)}
                  >
                    {suggestion}
                  </Button>
                ))}
              </Space>
            </div>
          </Empty>
        ) : (
          messages.map(renderMessage)
        )}
        {sending && pendingQuestion !== null && (
          <div
            data-role="user"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: space.xs,
              alignItems: 'flex-end',
            }}
          >
            <div
              style={{
                maxWidth: '85%',
                padding: space.sm,
                borderRadius: radius.card,
                border: `1px solid ${color.border}`,
                background: color.primaryBg,
                color: color.textPrimary,
                whiteSpace: 'pre-wrap',
              }}
            >
              {pendingQuestion}
            </div>
          </div>
        )}
        {sending && (
          <div
            data-role="assistant-streaming"
            style={{
              padding: space.sm,
              borderRadius: radius.card,
              border: `1px solid ${color.border}`,
              background: color.bgPage,
              color: color.textPrimary,
            }}
          >
            {streamingContent === '' ? (
              <Space size="small">
                <Spin size="small" />
                <Typography.Text type="secondary">
                  {t('v3.namespace.pages.search.pendingAnswer', {
                    seconds: elapsedSeconds,
                  })}
                </Typography.Text>
              </Space>
            ) : (
              <MarkdownContent content={streamingContent} streaming namespaceId={id} />
            )}
          </div>
        )}
        <div ref={endRef} />
        {askError !== null && (
          <Alert
            type="error"
            showIcon
            message={askError.message}
            action={
              <Button
                size="small"
                disabled={sending}
                onClick={() => void sendQuestion(askError.question)}
              >
                {t('v3.namespace.pages.search.retry')}
              </Button>
            }
          />
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
        <Input.TextArea
          aria-label={t('v3.namespace.pages.search.inputLabel')}
          placeholder={t('v3.namespace.pages.search.inputPlaceholder')}
          value={draft}
          disabled={sending || askDisabled}
          autoSize={{ minRows: 2, maxRows: 6 }}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onInputKeyDown}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: space.sm }}>
          {sending ? (
            <Button icon={<StopOutlined />} onClick={stopQuestion}>
              {t('v3.namespace.pages.search.stop')}
            </Button>
          ) : null}
          <Button
            type="primary"
            icon={<SendOutlined />}
            loading={sending}
            disabled={sending || draft.trim() === '' || askDisabled}
            onClick={() => void sendQuestion()}
          >
            {t('v3.namespace.pages.search.send')}
          </Button>
        </div>
      </div>
    </div>
  )

  const renderSearchResults = () => {
    if (searchLoading) return <Skeleton active paragraph={{ rows: 4 }} />
    if (searchError !== null) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('v3.namespace.pages.search.loadError', { reason: searchError })}
          action={
            <Button
              size="small"
              onClick={() => setSearchToken((value) => value + 1)}
            >
              {t('v3.namespace.pages.search.retry')}
            </Button>
          }
        />
      )
    }
    if (qParam.trim() === '') {
      return (
        <Typography.Text type="secondary">
          {t('v3.namespace.pages.search.initialResults')}
        </Typography.Text>
      )
    }
    if (items.length === 0) {
      return <Empty description={t('v3.namespace.pages.search.emptyResults')} />
    }
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
        {items.map((item, index) => {
          if (item.kind === 'qa') {
            return (
              <Card
                key={`qa-${item.qa_public_id}-${index}`}
                size="small"
                title={
                  <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                    {t('v3.namespace.pages.search.qaReference')}
                  </Tag>
                }
                extra={
                  <Typography.Text type="secondary">
                    {t('v3.namespace.pages.search.score', {
                      score: item.scores.final.toFixed(2),
                    })}
                  </Typography.Text>
                }
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                  <Typography.Text strong>{item.question}</Typography.Text>
                  <SearchResultContent item={item} />
                  {(() => {
                    const sourceLink = qaSourceLocationPath(id, item)
                    return sourceLink === undefined ? null : (
                      <div>
                        <Link to={sourceLink} style={{ color: 'var(--color-primary)' }}>
                          {t('v3.namespace.pages.search.locateSource')}
                        </Link>
                      </div>
                    )
                  })()}
                </div>
              </Card>
            )
          }
          if (item.kind !== 'passage') {
            return (
              <Card
                key={`${item.kind}-${item.public_id}-${index}`}
                size="small"
                title={
                  <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                    {t(GRAPH_KIND_LABEL_KEYS[item.kind])}
                  </Tag>
                }
                extra={
                  <Typography.Text type="secondary">
                    {t('v3.namespace.pages.search.score', {
                      score: item.scores.final.toFixed(2),
                    })}
                  </Typography.Text>
                }
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                  <Typography.Text strong>{item.title}</Typography.Text>
                  <SearchResultContent item={item} />
                  {item.evidence.length > 0 && (
                    <Space size="small" wrap>
                      <Typography.Text type="secondary">
                        {t('v3.namespace.pages.search.evidence')}
                      </Typography.Text>
                      {item.evidence.map((evidence) => (
                        <Tag key={evidence.public_id}>{evidence.type}</Tag>
                      ))}
                    </Space>
                  )}
                </div>
              </Card>
            )
          }
          const docId = item.document_public_id
          const title = titles[docId] ?? (titleCache.current.get(docId) || shortId(docId))
          const sourceLink = sourceLocationPath(id, item)
          const headingPath = Array.isArray(item.heading_path) ? item.heading_path : []
          const page =
            item.page_start === null || isRowRangeHeading(headingPath)
              ? null
              : item.page_end !== null && item.page_end !== item.page_start
                ? t('v3.namespace.pages.search.pageRange', {
                    start: item.page_start,
                    end: item.page_end,
                  })
                : t('v3.namespace.pages.search.pageSingle', {
                    page: item.page_start,
                  })
          return (
            <Card
              key={`${item.passage_public_id}-${index}`}
              size="small"
              title={
                <Link
                  to={sourceLink}
                >
                  {title}
                </Link>
              }
              extra={
                <Typography.Text type="secondary">
                  {t('v3.namespace.pages.search.score', {
                    score: item.scores.final.toFixed(2),
                  })}
                </Typography.Text>
              }
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: space.sm,
                }}
              >
                <SearchResultContent item={item} />
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: space.sm,
                  }}
                >
                  {page !== null && (
                    <Typography.Text type="secondary">{page}</Typography.Text>
                  )}
                  {headingPath.length > 0 && (
                    <Typography.Text type="secondary">
                      {headingPath.join(' / ')}
                    </Typography.Text>
                  )}
                  <Link to={sourceLink} style={{ color: 'var(--color-primary)' }}>
                    {t('v3.namespace.pages.search.locateSource')}
                  </Link>
                  {item.evidence.length > 0 && (
                    <Space size="small" wrap>
                      <Typography.Text type="secondary">
                        {t('v3.namespace.pages.search.evidence')}
                      </Typography.Text>
                      {item.evidence.map((evidence) => (
                        <Link
                          key={evidence.public_id}
                          to={sourceLocationPath(id, item, evidence.block_id, evidence.page)}
                        >
                          <Tag>{evidence.type}</Tag>
                        </Link>
                      ))}
                    </Space>
                  )}
                </div>
              </div>
            </Card>
          )
        })}
      </div>
    )
  }

  const renderSearch = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: space.sm,
        }}
      >
        <Input
          aria-label={t('v3.namespace.pages.search.searchLabel')}
          placeholder={t('v3.namespace.pages.search.searchPlaceholder')}
          value={searchInput}
          prefix={<SearchOutlined />}
          allowClear
          onChange={(event) => setSearchInput(event.target.value)}
          onPressEnter={(event) => {
            event.preventDefault()
            submitSearch()
          }}
          style={{ flex: '1 1 260px' }}
        />
        <Button
          type="primary"
          icon={searchLoading ? <LoadingOutlined spin /> : <SearchOutlined />}
          aria-busy={searchLoading}
          onClick={submitSearch}
        >
          {t('v3.namespace.pages.search.submit')}
        </Button>
      </div>
      {degraded.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={t('v3.namespace.pages.search.degradedTitle')}
          description={degraded.map((reason) => (
            <div key={reason}>{degradedLabel(reason)}</div>
          ))}
        />
      )}
      {renderSearchResults()}
    </div>
  )

  const renderAsk = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
      {askDisabled && <DisabledPluginNotice namespaceId={id} pluginKey="chat.qa" />}
      {narrow && (
        <div>
          <Button
            icon={<HistoryOutlined />}
            onClick={() => setHistoryOpen(true)}
          >
            {t('v3.namespace.pages.search.openHistory')}
          </Button>
        </div>
      )}
      <div
        style={{
          display: narrow ? 'block' : 'grid',
          gridTemplateColumns: narrow ? undefined : '280px minmax(0, 1fr)',
          gap: space.lg,
          alignItems: 'start',
        }}
      >
        {!narrow && (
          <aside
            style={{
              padding: space.md,
              border: `1px solid ${color.border}`,
              borderRadius: radius.card,
              background: color.bgSurface,
            }}
          >
            {renderSessionList()}
          </aside>
        )}
        <section
          style={{
            padding: space.md,
            border: `1px solid ${color.border}`,
            borderRadius: radius.card,
            background: color.bgSurface,
            minWidth: 0,
          }}
        >
          {renderConversation()}
        </section>
      </div>
      <Drawer
        open={historyOpen}
        placement="left"
        width={300}
        title={t('v3.namespace.pages.search.historyTitle')}
        onClose={() => setHistoryOpen(false)}
        destroyOnHidden
      >
        {renderSessionList()}
      </Drawer>
      <Modal
        open={renameTarget !== null}
        title={t('v3.namespace.pages.search.renameTitle')}
        okText={t('v3.namespace.pages.search.save')}
        cancelText={t('v3.namespace.pages.search.cancel')}
        confirmLoading={renaming}
        onOk={() => void submitRename()}
        onCancel={closeRename}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}>
          <Input
            aria-label={t('v3.namespace.pages.search.titleLabel')}
            placeholder={t('v3.namespace.pages.search.titleLabel')}
            value={renameTitle}
            disabled={renaming}
            onChange={(event) => setRenameTitle(event.target.value)}
            onPressEnter={() => void submitRename()}
          />
          {renameError !== null && (
            <Typography.Text type="danger">{renameError}</Typography.Text>
          )}
        </div>
      </Modal>
    </div>
  )

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
            <Typography.Title level={3}>
              {t('v3.namespace.pages.search.title')}
            </Typography.Title>
            <Tag color="purple">{t('v3.namespace.pages.search.qaBadge')}</Tag>
          </div>
          <p className="v3-page-subtitle">
            {t('v3.namespace.pages.search.subtitle')}
          </p>
        </div>
      </div>
      <Tabs
        activeKey={tab}
        onChange={switchTab}
        items={[
          { key: 'search', label: t('v3.namespace.pages.search.tabSearch') },
          { key: 'ask', label: t('v3.namespace.pages.search.tabAsk') },
        ]}
      />
      {tab === 'search' ? renderSearch() : renderAsk()}
    </div>
  )
}
