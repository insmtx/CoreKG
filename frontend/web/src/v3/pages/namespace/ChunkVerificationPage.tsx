import { useEffect, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Alert, Button, Card, Select, Space, Table, Typography } from 'antd'
import type { TableProps } from 'antd'
import { useTranslation } from 'react-i18next'
import type { DocumentDetailResponse, DocumentResponse } from '@corekg/contracts'
import { PageState } from '../../components/PageState'
import { space } from '../../design/tokens'
import { HttpError } from '@/api/v3/client'
import {
  getDocument,
  listDocumentPassages,
  listDocuments,
  type DocumentPassageItem,
} from '@/api/v3/domains/documents'

type Failure =
  | { kind: 'forbidden' }
  | { kind: 'error'; message: string }

function reasonOf(caught: unknown): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : ''
}

function pagesText(item: DocumentPassageItem): string {
  if (item.page_start === null && item.page_end === null) return ''
  return `${item.page_start ?? '?'} - ${item.page_end ?? '?'}`
}

export function ChunkVerificationPage(): ReactNode {
  const { t } = useTranslation('pages')
  const { id = '' } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const docParam = searchParams.get('doc') ?? ''
  const versionParam = searchParams.get('version') ?? ''
  const cursorParam = searchParams.get('cursor') ?? ''

  const [documents, setDocuments] = useState<DocumentResponse[]>([])
  const [docsLoading, setDocsLoading] = useState(true)
  const [docsFailure, setDocsFailure] = useState<Failure | null>(null)
  const [detail, setDetail] = useState<DocumentDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailFailure, setDetailFailure] = useState<Failure | null>(null)
  const [items, setItems] = useState<DocumentPassageItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [passagesLoading, setPassagesLoading] = useState(false)
  const [passagesFailure, setPassagesFailure] = useState<Failure | null>(null)
  const [selected, setSelected] = useState<DocumentPassageItem | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])

  useEffect(() => {
    if (id === '') return
    let cancelled = false
    setDocsLoading(true)
    setDocsFailure(null)
    void listDocuments(id, { limit: 100 })
      .then((body) => {
        if (!cancelled) setDocuments(body.items)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (caught instanceof HttpError && caught.status === 403) {
          setDocsFailure({ kind: 'forbidden' })
          return
        }
        setDocsFailure({
          kind: 'error',
          message: t('v3.namespace.pages.chunks.loadDocumentsError', {
            reason: reasonOf(caught),
          }),
        })
      })
      .finally(() => {
        if (!cancelled) setDocsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, reloadToken, t])

  useEffect(() => {
    if (docParam === '') {
      setDetail(null)
      setDetailFailure(null)
      setDetailLoading(false)
      return
    }
    let cancelled = false
    setDetail(null)
    setDetailLoading(true)
    setDetailFailure(null)
    setSelected(null)
    void getDocument(docParam)
      .then((body) => {
        if (!cancelled) setDetail(body)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (caught instanceof HttpError && caught.status === 403) {
          setDetailFailure({ kind: 'forbidden' })
        } else {
          setDetailFailure({
            kind: 'error',
            message: t('v3.namespace.pages.chunks.loadError', { reason: reasonOf(caught) }),
          })
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [docParam, reloadToken, t])

  const effectiveVersion =
    versionParam !== ''
      ? versionParam
      : (detail?.versions.find((version) => version.status === 'active')?.id ??
        detail?.versions[0]?.id ??
        '')

  useEffect(() => {
    if (id === '' || docParam === '' || detail === null || effectiveVersion === '') return
    let cancelled = false
    setPassagesLoading(true)
    setPassagesFailure(null)
    setSelected(null)
    void listDocumentPassages(docParam, {
      version_id: effectiveVersion,
      ...(cursorParam === '' ? {} : { cursor: cursorParam }),
      limit: 50,
    })
      .then((page) => {
        if (cancelled) return
        setItems(page.items)
        setNextCursor(page.next_cursor)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (caught instanceof HttpError && caught.status === 403) {
          setPassagesFailure({ kind: 'forbidden' })
        } else {
          setPassagesFailure({
            kind: 'error',
            message: t('v3.namespace.pages.chunks.loadError', { reason: reasonOf(caught) }),
          })
        }
      })
      .finally(() => {
        if (!cancelled) setPassagesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [cursorParam, detail, docParam, effectiveVersion, id, reloadToken, t])

  const docOptions = documents.map((document) => ({
    value: document.id,
    label: document.title.trim() === '' ? document.id : document.title,
  }))
  const versionOptions = (detail?.versions ?? []).map((version) => ({
    value: version.id,
    label: t('v3.namespace.pages.chunks.versionOption', {
      no: version.version_no,
      status: version.status,
    }),
  }))

  const selectDocument = (value: string) => {
    const next = new URLSearchParams(searchParams)
    next.set('doc', value)
    next.delete('version')
    next.delete('cursor')
    setCursorHistory([])
    setSearchParams(next)
  }

  const selectVersion = (value: string) => {
    const next = new URLSearchParams(searchParams)
    next.set('version', value)
    next.delete('cursor')
    setCursorHistory([])
    setSearchParams(next)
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

  const issuesOf = (item: DocumentPassageItem): string[] => {
    const issues: string[] = []
    if (item.content.trim() === '') issues.push(t('v3.namespace.pages.chunks.issueEmptyContent'))
    if (
      (item.page_start !== null || item.page_end !== null) &&
      (item.page_start === null ||
        item.page_end === null ||
        item.page_start > item.page_end)
    ) {
      issues.push(t('v3.namespace.pages.chunks.issuePageRange'))
    }
    if ((item.heading_path ?? []).length === 0) {
      issues.push(t('v3.namespace.pages.chunks.issueHeadingMissing'))
    }
    return issues
  }
  const issueCount = items.reduce((count, item) => count + issuesOf(item).length, 0)

  const columns: NonNullable<TableProps<DocumentPassageItem>['columns']> = [
    { title: t('v3.namespace.pages.chunks.columnSection'), dataIndex: 'section_no' },
    {
      title: t('v3.namespace.pages.chunks.columnHeading'),
      dataIndex: 'heading_path',
      render: (value: string[] | undefined) =>
        (value ?? []).length === 0
          ? t('v3.namespace.pages.chunks.headingRoot')
          : (value ?? []).join(' / '),
    },
    {
      title: t('v3.namespace.pages.chunks.columnPages'),
      key: 'pages',
      render: (_value, row) =>
        row.page_start === null && row.page_end === null
          ? t('v3.namespace.pages.chunks.pagesUnknown')
          : t('v3.namespace.pages.chunks.pagesValue', {
              start: row.page_start ?? '?',
              end: row.page_end ?? '?',
            }),
    },
    { title: t('v3.namespace.pages.chunks.columnType'), dataIndex: 'content_type' },
    {
      title: t('v3.namespace.pages.chunks.columnContent'),
      dataIndex: 'content',
      render: (value: string) => (
        <Typography.Paragraph style={{ margin: 0, whiteSpace: 'pre-wrap', maxWidth: 480 }}>
          {value}
        </Typography.Paragraph>
      ),
    },
    {
      title: t('v3.namespace.pages.chunks.columnActions'),
      key: 'actions',
      render: (_value, row) => (
        <Button type="link" onClick={() => setSelected(row)}>
          {t('v3.namespace.pages.chunks.view')}
        </Button>
      ),
    },
  ]

  const header = (
    <div className="v3-page-header">
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('v3.namespace.pages.chunks.title')}
        </Typography.Title>
        <p className="v3-page-subtitle">{t('v3.namespace.pages.chunks.subtitle')}</p>
      </div>
    </div>
  )

  if (docsLoading) {
    return (
      <div className="v3-page">
        {header}
        <PageState kind="loading" />
      </div>
    )
  }
  if (docsFailure?.kind === 'forbidden') {
    return (
      <div className="v3-page">
        {header}
        <PageState
          kind="forbidden"
          title={t('v3.namespace.pages.chunks.forbidden')}
          message={t('v3.namespace.pages.chunks.forbidden')}
        />
      </div>
    )
  }
  if (docsFailure?.kind === 'error') {
    return (
      <div className="v3-page">
        {header}
        <PageState
          kind="error"
          title={t('v3.namespace.pages.chunks.errorTitle')}
          message={docsFailure.message}
          retryLabel={t('v3.namespace.pages.chunks.retry')}
          onRetry={() => setReloadToken((value) => value + 1)}
        />
      </div>
    )
  }

  const refreshAction = (
    <Button onClick={() => setReloadToken((value) => value + 1)}>
      {t('v3.namespace.pages.chunks.refresh')}
    </Button>
  )

  let content: ReactNode
  if (docParam === '') {
    content = (
      <PageState
        kind="empty"
        title={t(
          documents.length === 0
            ? 'v3.namespace.pages.chunks.noDocuments'
            : 'v3.namespace.pages.chunks.selectPromptTitle',
        )}
        action={documents.length === 0 ? refreshAction : undefined}
      />
    )
  } else if (detailLoading) {
    content = <PageState kind="loading" />
  } else if (detailFailure?.kind === 'forbidden') {
    content = (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.chunks.forbidden')}
        message={t('v3.namespace.pages.chunks.forbidden')}
      />
    )
  } else if (detailFailure?.kind === 'error') {
    content = (
      <PageState
        kind="error"
        title={t('v3.namespace.pages.chunks.errorTitle')}
        message={detailFailure.message}
        retryLabel={t('v3.namespace.pages.chunks.retry')}
        onRetry={() => setReloadToken((value) => value + 1)}
      />
    )
  } else if (detail !== null && detail.versions.length === 0) {
    content = (
      <PageState
        kind="empty"
        title={t('v3.namespace.pages.chunks.emptyTitle')}
        action={refreshAction}
      />
    )
  } else if (passagesLoading) {
    content = <PageState kind="loading" />
  } else if (passagesFailure?.kind === 'forbidden') {
    content = (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.chunks.forbidden')}
        message={t('v3.namespace.pages.chunks.forbidden')}
      />
    )
  } else if (passagesFailure?.kind === 'error') {
    content = (
      <PageState
        kind="error"
        title={t('v3.namespace.pages.chunks.errorTitle')}
        message={passagesFailure.message}
        retryLabel={t('v3.namespace.pages.chunks.retry')}
        onRetry={() => setReloadToken((value) => value + 1)}
      />
    )
  } else if (items.length === 0) {
    content = (
      <PageState
        kind="empty"
        title={t('v3.namespace.pages.chunks.emptyTitle')}
        action={refreshAction}
      />
    )
  } else {
    content = (
      <Space direction="vertical" size={space.lg} style={{ width: '100%' }}>
        <Alert
          type={issueCount > 0 ? 'warning' : 'success'}
          showIcon
          message={t('v3.namespace.pages.chunks.summaryTitle')}
          description={
            <Space wrap>
              <Typography.Text>
                {t('v3.namespace.pages.chunks.summaryChecked', { count: items.length })}
              </Typography.Text>
              <Typography.Text>
                {issueCount > 0
                  ? t('v3.namespace.pages.chunks.summaryIssues', { count: issueCount })
                  : t('v3.namespace.pages.chunks.summaryOk')}
              </Typography.Text>
            </Space>
          }
        />
        <Card>
          <Table<DocumentPassageItem>
            rowKey="public_id"
            columns={columns}
            dataSource={items}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
          <Space style={{ marginTop: space.md }}>
            <Button disabled={cursorHistory.length === 0} onClick={goPrevious}>
              {t('v3.namespace.pages.chunks.previousPage')}
            </Button>
            <Button disabled={nextCursor === null} onClick={goNext}>
              {t('v3.namespace.pages.chunks.nextPage')}
            </Button>
          </Space>
        </Card>
        {selected !== null && (
          <Card
            title={t('v3.namespace.pages.chunks.drawerTitle')}
            extra={
              <Button onClick={() => setSelected(null)}>
                {t('v3.namespace.pages.chunks.close')}
              </Button>
            }
          >
            <Space direction="vertical" size={space.sm} style={{ width: '100%' }}>
              <Typography.Text>
                {t('v3.namespace.pages.chunks.detailId')}: {selected.public_id}
              </Typography.Text>
              <Typography.Text>
                {t('v3.namespace.pages.chunks.detailHeading')}:{' '}
                {(selected.heading_path ?? []).length === 0
                  ? t('v3.namespace.pages.chunks.headingRoot')
                  : (selected.heading_path ?? []).join(' / ')}
              </Typography.Text>
              <Typography.Text>
                {t('v3.namespace.pages.chunks.detailPages')}:{' '}
                {pagesText(selected) === ''
                  ? t('v3.namespace.pages.chunks.pagesUnknown')
                  : t('v3.namespace.pages.chunks.pagesValue', {
                      start: selected.page_start ?? '?',
                      end: selected.page_end ?? '?',
                    })}
              </Typography.Text>
              <Typography.Text>
                {t('v3.namespace.pages.chunks.detailMeta')}: {selected.content_type}
              </Typography.Text>
              <Typography.Text strong>
                {t('v3.namespace.pages.chunks.detailContent')}
              </Typography.Text>
              <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                {selected.content}
              </Typography.Paragraph>
            </Space>
          </Card>
        )}
      </Space>
    )
  }

  return (
    <div className="v3-page">
      {header}
      <Card>
        <Space wrap size={space.sm}>
          <Space direction="vertical" size={2}>
            <Typography.Text type="secondary">
              {t('v3.namespace.pages.chunks.documentLabel')}
            </Typography.Text>
            <Select
              aria-label={t('v3.namespace.pages.chunks.documentLabel')}
              style={{ minWidth: 240 }}
              value={docParam === '' ? undefined : docParam}
              placeholder={t('v3.namespace.pages.chunks.documentPlaceholder')}
              options={docOptions}
              onChange={selectDocument}
              showSearch
              optionFilterProp="label"
            />
          </Space>
          <Space direction="vertical" size={2}>
            <Typography.Text type="secondary">
              {t('v3.namespace.pages.chunks.versionLabel')}
            </Typography.Text>
            <Select
              aria-label={t('v3.namespace.pages.chunks.versionLabel')}
              style={{ minWidth: 200 }}
              value={effectiveVersion === '' ? undefined : effectiveVersion}
              placeholder={t('v3.namespace.pages.chunks.versionPlaceholder')}
              options={versionOptions}
              onChange={selectVersion}
              disabled={docParam === '' || versionOptions.length === 0}
            />
          </Space>
          <Button
            onClick={() => setReloadToken((value) => value + 1)}
            style={{ alignSelf: 'end' }}
          >
            {t('v3.namespace.pages.chunks.refresh')}
          </Button>
        </Space>
      </Card>
      {content}
    </div>
  )
}
