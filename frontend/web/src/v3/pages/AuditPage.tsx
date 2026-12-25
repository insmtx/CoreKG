import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, App, Button, Card, Drawer, Input, Space, Table, Typography } from 'antd'
import type { TableProps } from 'antd'
import { useTranslation } from 'react-i18next'
import type { AuditLogResponse } from '@corekg/contracts'
import useLocalStore from '@/stores/local'
import { HttpError } from '@/api/v3/client'
import {
  exportAuditLog,
  listAuditLogs,
  type AuditLogFilterQuery,
} from '@/api/v3/domains/audit'
import { PageState } from '../components/PageState'
import { space } from '../design/tokens'

const PAGE_SIZE = 50
const EXPORT_LIMIT = 10000

const FILTER_FIELDS = [
  'action',
  'resource_type',
  'resource_id',
  'actor_id',
  'dept_id',
  'namespace_id',
  'from',
  'to',
] as const

type FilterField = (typeof FILTER_FIELDS)[number]
type Drafts = Record<FilterField, string>

type ParsedFilters =
  | { ok: true; query: AuditLogFilterQuery }
  | { ok: false; error: 'invalidId' | 'invalidDateRange' }

type Failure = { kind: 'forbidden' } | { kind: 'error'; message: string }

function emptyDrafts(): Drafts {
  return {
    action: '',
    resource_type: '',
    resource_id: '',
    actor_id: '',
    dept_id: '',
    namespace_id: '',
    from: '',
    to: '',
  }
}

function readDrafts(params: URLSearchParams): Drafts {
  return Object.fromEntries(
    FILTER_FIELDS.map((field) => [field, params.get(field) ?? '']),
  ) as Drafts
}

function parsePositiveId(value: string): number | null | 'invalid' {
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (!/^[1-9]\d*$/.test(trimmed)) return 'invalid'
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : 'invalid'
}

function parseFilters(drafts: Drafts): ParsedFilters {
  const ids: Partial<Record<'resource_id' | 'actor_id' | 'dept_id' | 'namespace_id', number>> = {}
  for (const field of ['resource_id', 'actor_id', 'dept_id', 'namespace_id'] as const) {
    const parsed = parsePositiveId(drafts[field])
    if (parsed === 'invalid') return { ok: false, error: 'invalidId' }
    if (parsed !== null) ids[field] = parsed
  }
  const from = drafts.from.trim()
  const to = drafts.to.trim()
  if (from !== '' && to !== '') {
    const fromTime = Date.parse(from)
    const toTime = Date.parse(to)
    if (Number.isNaN(fromTime) || Number.isNaN(toTime) || fromTime > toTime) {
      return { ok: false, error: 'invalidDateRange' }
    }
  }
  const action = drafts.action.trim()
  const resourceType = drafts.resource_type.trim()
  return {
    ok: true,
    query: {
      ...(action === '' ? {} : { action }),
      ...(resourceType === '' ? {} : { resource_type: resourceType }),
      ...ids,
      ...(from === '' ? {} : { from }),
      ...(to === '' ? {} : { to }),
    },
  }
}

function toDraftsParams(drafts: Drafts): URLSearchParams {
  const next = new URLSearchParams()
  for (const field of FILTER_FIELDS) {
    const value = drafts[field].trim()
    if (value !== '') next.set(field, value)
  }
  return next
}

function reasonOf(caught: unknown): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : ''
}

function valueText(value: unknown, none: string): string {
  if (value === null || value === undefined) return none
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}

export function AuditPage(): ReactNode {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const userInfo = useLocalStore((state) => state.userInfo)
  const uinList = useLocalStore((state) => state.uinList)
  const currentUin = useMemo(
    () => uinList.find((item) => String(item.id) === String(userInfo.uinId)),
    [uinList, userInfo.uinId],
  )
  const isSysAdmin = currentUin?.role === 'sys_admin'

  const [searchParams, setSearchParams] = useSearchParams()
  const queryKey = searchParams.toString()
  const cursorParam = new URLSearchParams(queryKey).get('cursor') ?? ''
  const [drafts, setDrafts] = useState<Drafts>(() => readDrafts(searchParams))
  const [validationError, setValidationError] = useState<string | null>(null)
  const [items, setItems] = useState<AuditLogResponse[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [selected, setSelected] = useState<AuditLogResponse | null>(null)
  const [exporting, setExporting] = useState<'csv' | 'jsonl' | null>(null)

  useEffect(() => {
    setDrafts(readDrafts(new URLSearchParams(queryKey)))
  }, [queryKey])

  useEffect(() => {
    if (!isSysAdmin) {
      setLoading(false)
      return
    }
    const params = new URLSearchParams(queryKey)
    const parsed = parseFilters(readDrafts(params))
    if (!parsed.ok) {
      setValidationError(
        t(
          parsed.error === 'invalidId'
            ? 'v3.namespace.pages.audit.invalidId'
            : 'v3.namespace.pages.audit.invalidDateRange',
        ),
      )
      setItems([])
      setNextCursor(null)
      setLoading(false)
      setFailure(null)
      return
    }
    setValidationError(null)
    let cancelled = false
    setLoading(true)
    setFailure(null)
    const cursor = params.get('cursor') ?? ''
    void listAuditLogs({
      ...parsed.query,
      ...(cursor === '' ? {} : { cursor }),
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
          return
        }
        setFailure({
          kind: 'error',
          message: t('v3.namespace.pages.audit.loadError', { reason: reasonOf(caught) }),
        })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isSysAdmin, queryKey, reloadToken, t])

  if (!isSysAdmin) {
    return (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.audit.forbiddenTitle')}
        message={t('v3.namespace.pages.audit.forbidden')}
      />
    )
  }

  function updateDraft(field: FilterField, value: string) {
    setDrafts((previous) => ({ ...previous, [field]: value }))
  }

  function applyQuery() {
    const parsed = parseFilters(drafts)
    if (!parsed.ok) {
      setValidationError(
        t(
          parsed.error === 'invalidId'
            ? 'v3.namespace.pages.audit.invalidId'
            : 'v3.namespace.pages.audit.invalidDateRange',
        ),
      )
      return
    }
    setValidationError(null)
    setCursorHistory([])
    setSearchParams(toDraftsParams(drafts))
  }

  function resetQuery() {
    setDrafts(emptyDrafts())
    setValidationError(null)
    setCursorHistory([])
    setSearchParams({})
  }

  function goNext() {
    if (nextCursor === null) return
    setCursorHistory((history) => [...history, cursorParam])
    const next = new URLSearchParams(queryKey)
    next.set('cursor', nextCursor)
    setSearchParams(next)
  }

  function goPrevious() {
    if (cursorHistory.length === 0) return
    const previous = cursorHistory[cursorHistory.length - 1] ?? ''
    setCursorHistory((history) => history.slice(0, -1))
    const next = new URLSearchParams(queryKey)
    if (previous === '') next.delete('cursor')
    else next.set('cursor', previous)
    setSearchParams(next)
  }

  async function handleExport(format: 'csv' | 'jsonl') {
    const parsed = parseFilters(drafts)
    if (!parsed.ok) {
      setValidationError(
        t(
          parsed.error === 'invalidId'
            ? 'v3.namespace.pages.audit.invalidId'
            : 'v3.namespace.pages.audit.invalidDateRange',
        ),
      )
      return
    }
    setValidationError(null)
    setExporting(format)
    try {
      const blob = await exportAuditLog({
        ...parsed.query,
        format,
        limit: EXPORT_LIMIT,
      })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `audit-logs.${format}`
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      message.success(t('v3.namespace.pages.audit.exportDone'))
    } catch (caught) {
      if (caught instanceof HttpError && caught.status === 403) {
        setFailure({ kind: 'forbidden' })
      } else {
        message.error(
          t('v3.namespace.pages.audit.exportError', { reason: reasonOf(caught) }),
        )
      }
    } finally {
      setExporting(null)
    }
  }

  const none = t('v3.namespace.pages.audit.none')
  const columns: NonNullable<TableProps<AuditLogResponse>['columns']> = [
    {
      title: t('v3.namespace.pages.audit.columnCreatedAt'),
      dataIndex: 'created_at',
      render: (value: string) => new Date(value).toLocaleString(),
    },
    {
      title: t('v3.namespace.pages.audit.columnAction'),
      dataIndex: 'action',
    },
    {
      title: t('v3.namespace.pages.audit.columnResource'),
      key: 'resource',
      render: (_value, row) =>
        row.resource_id === null
          ? row.resource_type
          : t('v3.namespace.pages.audit.resourceValue', {
              type: row.resource_type,
              id: row.resource_id,
            }),
    },
    {
      title: t('v3.namespace.pages.audit.columnActor'),
      dataIndex: 'actor_id',
      render: (value: string | null) => value ?? none,
    },
    {
      title: t('v3.namespace.pages.audit.columnNamespace'),
      dataIndex: 'namespace_id',
      render: (value: string | null) => value ?? none,
    },
    {
      title: t('v3.namespace.pages.audit.columnDecision'),
      dataIndex: 'decision',
      render: (value: unknown) => valueText(value, none),
    },
    {
      title: t('v3.namespace.pages.audit.columnDetail'),
      key: 'detail',
      render: (_value, row) => (
        <Button type="link" onClick={() => setSelected(row)}>
          {t('v3.namespace.pages.audit.columnDetail')}
        </Button>
      ),
    },
  ]

  const filterField = (
    field: FilterField,
    labelKey:
      | 'filterAction'
      | 'filterResourceType'
      | 'filterResourceId'
      | 'filterActorId'
      | 'filterNamespaceId'
      | 'filterFrom'
      | 'filterTo',
    width = 160,
  ) => (
    <Space direction="vertical" size={2}>
      <Typography.Text type="secondary">
        {t(`v3.namespace.pages.audit.${labelKey}`)}
      </Typography.Text>
      <Input
        aria-label={t(`v3.namespace.pages.audit.${labelKey}`)}
        style={{ width }}
        value={drafts[field]}
        onChange={(event) => updateDraft(field, event.target.value)}
        onPressEnter={applyQuery}
      />
    </Space>
  )

  let content: ReactNode
  if (loading) {
    content = <PageState kind="loading" />
  } else if (failure?.kind === 'forbidden') {
    content = (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.audit.forbiddenTitle')}
        message={t('v3.namespace.pages.audit.forbidden')}
      />
    )
  } else if (failure?.kind === 'error') {
    content = (
      <PageState
        kind="error"
        title={t('v3.namespace.pages.audit.errorTitle')}
        message={failure.message}
        retryLabel={t('v3.namespace.pages.audit.retry')}
        onRetry={() => setReloadToken((value) => value + 1)}
      />
    )
  } else if (validationError !== null) {
    content = <Alert type="error" showIcon message={validationError} />
  } else if (items.length === 0) {
    content = (
      <PageState
        kind="empty"
        title={t('v3.namespace.pages.audit.emptyTitle')}
        action={
          <Button onClick={() => setReloadToken((value) => value + 1)}>
            {t('v3.namespace.pages.audit.refresh')}
          </Button>
        }
      />
    )
  } else {
    content = (
      <Card>
        <Table<AuditLogResponse>
          rowKey="id"
          columns={columns}
          dataSource={items}
          pagination={false}
          scroll={{ x: 'max-content' }}
        />
        <Space style={{ marginTop: space.md }}>
          <Button disabled={cursorHistory.length === 0} onClick={goPrevious}>
            {t('v3.namespace.pages.audit.previousPage')}
          </Button>
          <Button disabled={nextCursor === null} onClick={goNext}>
            {t('v3.namespace.pages.audit.nextPage')}
          </Button>
        </Space>
      </Card>
    )
  }

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {t('v3.namespace.pages.audit.title')}
          </Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.audit.subtitle')}</p>
        </div>
        <Space wrap>
          <Button
            loading={exporting === 'csv'}
            disabled={exporting !== null}
            onClick={() => void handleExport('csv')}
          >
            {exporting === 'csv'
              ? t('v3.namespace.pages.audit.exporting')
              : t('v3.namespace.pages.audit.exportCsv')}
          </Button>
          <Button
            loading={exporting === 'jsonl'}
            disabled={exporting !== null}
            onClick={() => void handleExport('jsonl')}
          >
            {exporting === 'jsonl'
              ? t('v3.namespace.pages.audit.exporting')
              : t('v3.namespace.pages.audit.exportJsonl')}
          </Button>
        </Space>
      </div>

      <Card>
        <Space wrap size={space.sm} align="end">
          {filterField('action', 'filterAction')}
          {filterField('resource_type', 'filterResourceType')}
          {filterField('resource_id', 'filterResourceId')}
          {filterField('actor_id', 'filterActorId')}
          {filterField('namespace_id', 'filterNamespaceId')}
          {filterField('from', 'filterFrom', 220)}
          {filterField('to', 'filterTo', 220)}
          <Button type="primary" onClick={applyQuery}>
            {t('v3.namespace.pages.audit.query')}
          </Button>
          <Button onClick={resetQuery}>{t('v3.namespace.pages.audit.reset')}</Button>
        </Space>
      </Card>

      {content}

      <Drawer
        open={selected !== null}
        width={560}
        title={t('v3.namespace.pages.audit.detailTitle')}
        onClose={() => setSelected(null)}
      >
        {selected !== null && (
          <Space direction="vertical" size={space.md} style={{ width: '100%' }}>
            <Typography.Text>
              {t('v3.namespace.pages.audit.traceId')}: {selected.trace_id ?? none}
            </Typography.Text>
            <Typography.Text strong>{t('v3.namespace.pages.audit.before')}</Typography.Text>
            <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
              {valueText(selected.before, none)}
            </Typography.Paragraph>
            <Typography.Text strong>{t('v3.namespace.pages.audit.after')}</Typography.Text>
            <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
              {valueText(selected.after, none)}
            </Typography.Paragraph>
            <Typography.Text strong>{t('v3.namespace.pages.audit.decision')}</Typography.Text>
            <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
              {valueText(selected.decision, none)}
            </Typography.Paragraph>
            <Button onClick={() => setSelected(null)}>
              {t('v3.namespace.pages.audit.close')}
            </Button>
          </Space>
        )}
      </Drawer>
    </div>
  )
}
