import { useEffect, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Button, Card, Input, Select, Space, Table, Tag, Typography } from 'antd'
import type { TableProps } from 'antd'
import { useTranslation } from 'react-i18next'
import { TASK_STATUSES, type TaskStatus, type TaskSummary } from '@corekg/contracts'
import { PageState } from '../../components/PageState'
import { space } from '../../design/tokens'
import { useNamespaceStore } from '../../namespace/store'
import { HttpError } from '@/api/v3/client'
import { listNamespaceTasks } from '@/api/v3/domains/tasks'

const STATUS_COLORS: Record<TaskStatus, string> = {
  pending: 'default',
  running: 'blue',
  succeeded: 'green',
  failed: 'red',
  retrying: 'orange',
  dead_letter: 'magenta',
  canceled: 'default',
}

const PAGE_SIZE = 50

const STATUS_TRANSLATION_KEYS = {
  pending: 'v3.namespace.pages.tasks.statuses.pending',
  running: 'v3.namespace.pages.tasks.statuses.running',
  succeeded: 'v3.namespace.pages.tasks.statuses.succeeded',
  failed: 'v3.namespace.pages.tasks.statuses.failed',
  retrying: 'v3.namespace.pages.tasks.statuses.retrying',
  dead_letter: 'v3.namespace.pages.tasks.statuses.dead_letter',
  canceled: 'v3.namespace.pages.tasks.statuses.canceled',
} as const satisfies Record<TaskStatus, string>

function statusTranslationKey(status: TaskStatus): (typeof STATUS_TRANSLATION_KEYS)[TaskStatus] {
  return STATUS_TRANSLATION_KEYS[status]
}

export function TasksPage(): ReactNode {
  const { t } = useTranslation('pages')
  const { id = '' } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const isAdmin = namespace?.is_admin === true
  const statusParam = searchParams.get('status') ?? ''
  const queueParam = searchParams.get('queue') ?? ''
  const jobTypeParam = searchParams.get('job_type') ?? ''
  const cursorParam = searchParams.get('cursor') ?? ''

  const [draftStatus, setDraftStatus] = useState(statusParam)
  const [draftQueue, setDraftQueue] = useState(queueParam)
  const [draftJobType, setDraftJobType] = useState(jobTypeParam)
  const [items, setItems] = useState<TaskSummary[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<
    { kind: 'forbidden' } | { kind: 'error'; message: string } | null
  >(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])

  useEffect(() => {
    setDraftStatus(statusParam)
    setDraftQueue(queueParam)
    setDraftJobType(jobTypeParam)
  }, [jobTypeParam, queueParam, statusParam])

  useEffect(() => {
    if (!isAdmin || id === '') return
    let cancelled = false
    setLoading(true)
    setFailure(null)
    void listNamespaceTasks(id, {
      ...(statusParam === '' ? {} : { status: statusParam as TaskStatus }),
      ...(queueParam === '' ? {} : { queue: queueParam }),
      ...(jobTypeParam === '' ? {} : { job_type: jobTypeParam }),
      ...(cursorParam === '' ? {} : { cursor: Number(cursorParam) }),
      limit: PAGE_SIZE,
    })
      .then((page) => {
        if (cancelled) return
        setItems(page.items)
        setNextCursor(page.next_cursor)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (caught instanceof HttpError && caught.status === 403) {
          setFailure({ kind: 'forbidden' })
        } else {
          setFailure({
            kind: 'error',
            message: t('v3.namespace.pages.tasks.loadError', {
              reason: caught instanceof Error && caught.message !== '' ? caught.message : '',
            }),
          })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [cursorParam, id, isAdmin, jobTypeParam, queueParam, reloadToken, statusParam, t])

  if (!isAdmin) {
    return (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.tasks.forbidden')}
        message={t('v3.namespace.pages.tasks.forbidden')}
      />
    )
  }

  const applyFilters = () => {
    const next = new URLSearchParams()
    const status = draftStatus.trim()
    const queue = draftQueue.trim()
    const jobType = draftJobType.trim()
    if (status !== '') next.set('status', status)
    if (queue !== '') next.set('queue', queue)
    if (jobType !== '') next.set('job_type', jobType)
    setCursorHistory([])
    setSearchParams(next)
  }

  const clearFilters = () => {
    setDraftStatus('')
    setDraftQueue('')
    setDraftJobType('')
    setCursorHistory([])
    setSearchParams({})
  }

  const goNext = () => {
    if (nextCursor === null) return
    setCursorHistory((history) => [...history, cursorParam])
    const next = new URLSearchParams(searchParams)
    next.set('cursor', nextCursor)
    setSearchParams(next)
  }

  const goPrevious = () => {
    if (cursorHistory.length === 0) return
    const previous = cursorHistory[cursorHistory.length - 1] ?? ''
    setCursorHistory((history) => history.slice(0, -1))
    const next = new URLSearchParams(searchParams)
    if (previous === '') next.delete('cursor')
    else next.set('cursor', previous)
    setSearchParams(next)
  }

  const columns: NonNullable<TableProps<TaskSummary>['columns']> = [
    {
      title: t('v3.namespace.pages.tasks.columnStatus'),
      dataIndex: 'status',
      render: (value: TaskStatus) => (
        <Tag color={STATUS_COLORS[value]}>{t(statusTranslationKey(value))}</Tag>
      ),
    },
    { title: t('v3.namespace.pages.tasks.columnQueue'), dataIndex: 'queue' },
    { title: t('v3.namespace.pages.tasks.columnJobType'), dataIndex: 'job_type' },
    {
      title: t('v3.namespace.pages.tasks.columnProgress'),
      dataIndex: 'progress',
      render: (value: number) => t('v3.namespace.pages.tasks.progressValue', { value }),
    },
    {
      title: t('v3.namespace.pages.tasks.columnAttempts'),
      key: 'attempts',
      render: (_value, row) =>
        t('v3.namespace.pages.tasks.attemptsValue', {
          attempts: row.attempts,
          max: row.max_attempts,
        }),
    },
    {
      title: t('v3.namespace.pages.tasks.columnError'),
      dataIndex: 'last_error',
      render: (value: string) => value || t('v3.namespace.pages.tasks.none'),
    },
    {
      title: t('v3.namespace.pages.tasks.columnId'),
      dataIndex: 'id',
    },
    {
      title: t('v3.namespace.pages.tasks.columnCreatedAt'),
      dataIndex: 'created_at',
      render: (value: string) => new Date(value).toLocaleString(),
    },
    {
      title: t('v3.namespace.pages.tasks.columnFinishedAt'),
      dataIndex: 'finished_at',
      render: (value: string | null) =>
        value === null ? t('v3.namespace.pages.tasks.none') : new Date(value).toLocaleString(),
    },
  ]

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {t('v3.namespace.pages.tasks.title')}
          </Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.tasks.subtitle')}</p>
        </div>
      </div>

      <Card>
        <Space wrap size={space.sm}>
          <Space direction="vertical" size={2}>
            <Typography.Text type="secondary">
              {t('v3.namespace.pages.tasks.filterStatus')}
            </Typography.Text>
            <Select<TaskStatus | ''>
              aria-label={t('v3.namespace.pages.tasks.filterStatus')}
              style={{ minWidth: 160 }}
              value={TASK_STATUSES.includes(draftStatus as TaskStatus)
                ? (draftStatus as TaskStatus)
                : ''}
              options={[
                { value: '', label: t('v3.namespace.pages.tasks.allStatuses') },
                ...TASK_STATUSES.map((status) => ({
                  value: status,
                  label: t(statusTranslationKey(status)),
                })),
              ]}
              onChange={(value) => setDraftStatus(value)}
            />
          </Space>
          <Space direction="vertical" size={2}>
            <Typography.Text type="secondary">
              {t('v3.namespace.pages.tasks.filterQueue')}
            </Typography.Text>
            <Input
              aria-label={t('v3.namespace.pages.tasks.filterQueue')}
              value={draftQueue}
              onChange={(event) => setDraftQueue(event.target.value)}
            />
          </Space>
          <Space direction="vertical" size={2}>
            <Typography.Text type="secondary">
              {t('v3.namespace.pages.tasks.filterJobType')}
            </Typography.Text>
            <Input
              aria-label={t('v3.namespace.pages.tasks.filterJobType')}
              value={draftJobType}
              onChange={(event) => setDraftJobType(event.target.value)}
            />
          </Space>
          <Button onClick={applyFilters}>{t('v3.namespace.pages.tasks.applyFilters')}</Button>
          <Button onClick={clearFilters}>{t('v3.namespace.pages.tasks.clearFilters')}</Button>
        </Space>
      </Card>

      {failure?.kind === 'forbidden' ? (
        <PageState
          kind="forbidden"
          title={t('v3.namespace.pages.tasks.forbidden')}
          message={t('v3.namespace.pages.tasks.forbidden')}
        />
      ) : failure?.kind === 'error' ? (
        <PageState
          kind="error"
          title={t('v3.namespace.pages.tasks.errorTitle')}
          message={failure.message}
          retryLabel={t('v3.namespace.pages.tasks.retry')}
          onRetry={() => setReloadToken((value) => value + 1)}
        />
      ) : loading ? (
        <PageState kind="loading" />
      ) : items.length === 0 ? (
        <PageState
          kind="empty"
          title={t('v3.namespace.pages.tasks.emptyTitle')}
          action={
            <Button onClick={() => setReloadToken((value) => value + 1)}>
              {t('v3.namespace.pages.tasks.emptyAction')}
            </Button>
          }
        />
      ) : (
        <Card>
          <Table<TaskSummary>
            rowKey="id"
            columns={columns}
            dataSource={items}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
          <Space style={{ marginTop: space.md }}>
            <Button disabled={cursorHistory.length === 0} onClick={goPrevious}>
              {t('v3.namespace.pages.tasks.previousPage')}
            </Button>
            <Button disabled={nextCursor === null} onClick={goNext}>
              {t('v3.namespace.pages.tasks.nextPage')}
            </Button>
          </Space>
        </Card>
      )}
    </div>
  )
}
