import { useCallback, useEffect, useState } from 'react'
import {
  App,
  Button,
  Card,
  Checkbox,
  Empty,
  InputNumber,
  Select,
  Space,
  Table,
  Tag,
  Upload,
} from 'antd'
import type { UploadProps } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  approveReview,
  batchPublish,
  listExtractions,
  listGraphDocuments,
  listReviews,
  rejectReview,
  triggerExtraction,
  uploadGraphDocument,
  type ExtractionRun,
  type GraphDocumentNode,
  type GraphEdge,
  type ReviewCandidate,
  type ReviewFilters,
} from '@/api/v3/domains/graph'
import { statusLabel } from '../../status'

export function ReviewPanel(props: {
  graphId: string
  namespaceId: string
  edges: GraphEdge[]
  active?: boolean
  onGraphChanged?: (nodePublicId?: string) => Promise<void> | void
}) {
  const { graphId, namespaceId, edges } = props
  const active = props.active ?? true
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [documents, setDocuments] = useState<GraphDocumentNode[]>([])
  const [selectedDocs, setSelectedDocs] = useState<string[]>([])
  const [runs, setRuns] = useState<ExtractionRun[]>([])
  const [reviews, setReviews] = useState<ReviewCandidate[]>([])
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [focusedEvidence, setFocusedEvidence] = useState(false)
  const [loading, setLoading] = useState(true)
  const [targetType, setTargetType] = useState<'entity' | 'relation' | undefined>()
  const [minConfidence, setMinConfidence] = useState<number | null>(null)
  const [maxConfidence, setMaxConfidence] = useState<number | null>(null)
  const [limit, setLimit] = useState(100)

  const filters: ReviewFilters = {
    ...(targetType === undefined ? {} : { target_type: targetType }),
    ...(minConfidence === null ? {} : { min_confidence: minConfidence }),
    ...(maxConfidence === null ? {} : { max_confidence: maxConfidence }),
    limit,
  }

  const loadReviews = useCallback(async () => {
    try {
      const reviewPage = await listReviews(graphId, {
        ...(targetType === undefined ? {} : { target_type: targetType }),
        ...(minConfidence === null ? {} : { min_confidence: minConfidence }),
        ...(maxConfidence === null ? {} : { max_confidence: maxConfidence }),
        limit,
      })
      setReviews(reviewPage.items)
      setActiveIndex((index) => Math.min(index, Math.max(reviewPage.items.length - 1, 0)))
      setSelectedCandidates((current) =>
        current.filter((id) => reviewPage.items.some((item) => item.public_id === id)),
      )
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.review.loadCandidatesFailed'),
      )
    }
  }, [graphId, limit, maxConfidence, message, minConfidence, t, targetType])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [docPage, runPage] = await Promise.all([
        listGraphDocuments(namespaceId),
        listExtractions(graphId),
      ])
      setDocuments(docPage.items.filter((node) => !node.is_dir && node.document_id !== null))
      setRuns(runPage.items)
      await loadReviews()
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.review.loadDataFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, loadReviews, message, namespaceId, t])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setActiveIndex(0)
    setFocusedEvidence(false)
  }, [targetType, minConfidence, maxConfidence, limit])

  const upload: UploadProps['customRequest'] = (options) => {
    const file = options.file as File
    uploadGraphDocument(namespaceId, file, (progress) => options.onProgress?.(progress))
      .then(async (result) => {
        options.onSuccess?.(result)
        message.success(
          t('v3.namespace.pages.graph.review.uploaded', {
            title: result.document.title,
            status: statusLabel(result.parse_status),
          }),
        )
        await load()
      })
      .catch((error: unknown) => {
        options.onError?.(error instanceof Error ? error : new Error(String(error)))
        message.error(
          error instanceof Error
            ? error.message
            : t('v3.namespace.pages.graph.review.uploadFailed'),
        )
      })
  }

  const startExtraction = async () => {
    try {
      const result = await triggerExtraction(graphId, {
        ...(selectedDocs.length === 0 ? {} : { document_ids: selectedDocs }),
      })
      if (result.items.length === 0) {
        message.warning(t('v3.namespace.pages.graph.review.noParsedDocs'))
      } else {
        message.success(
          t('v3.namespace.pages.graph.review.queued', { count: result.items.length }),
        )
      }
      await load()
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.review.triggerFailed'),
      )
    }
  }

  const decide = useCallback(
    async (candidateId: string, approve: boolean) => {
      try {
        if (approve) {
          const result = await approveReview(candidateId, 'approved in review panel')
          message.success(
            t('v3.namespace.pages.graph.review.approved', {
              decision: statusLabel(result.decision),
            }),
          )
          await props.onGraphChanged?.(result.target_public_id ?? undefined)
        } else {
          await rejectReview(candidateId, 'rejected in review panel')
          message.success(t('v3.namespace.pages.graph.review.rejected'))
        }
        await loadReviews()
      } catch (error) {
        message.error(
          error instanceof Error
            ? error.message
            : t('v3.namespace.pages.graph.review.actionFailed'),
        )
      }
    },
    [loadReviews, message, props, t],
  )

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (reviews.length === 0) return
      const current = reviews[Math.min(activeIndex, reviews.length - 1)]
      if (event.key === 'j' || event.key === 'J') {
        event.preventDefault()
        setFocusedEvidence(false)
        setActiveIndex((index) => Math.min(index + 1, reviews.length - 1))
      } else if (event.key === 'k' || event.key === 'K') {
        event.preventDefault()
        setFocusedEvidence(false)
        setActiveIndex((index) => Math.max(index - 1, 0))
      } else if ((event.key === 'a' || event.key === 'A') && current !== undefined) {
        event.preventDefault()
        void decide(current.public_id, true)
      } else if ((event.key === 'r' || event.key === 'R') && current !== undefined) {
        event.preventDefault()
        void decide(current.public_id, false)
      } else if (event.key === 'Tab' && current !== undefined) {
        if (!focusedEvidence) {
          event.preventDefault()
          setFocusedEvidence(true)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, activeIndex, decide, focusedEvidence, reviews])

  const publishSelected = async () => {
    if (selectedCandidates.length === 0) return
    try {
      await batchPublish(graphId, selectedCandidates)
      message.success(
        t('v3.namespace.pages.graph.review.batchSubmitted', {
          count: selectedCandidates.length,
        }),
      )
      setSelectedCandidates([])
      await props.onGraphChanged?.()
      await loadReviews()
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.review.batchPublishFailed'),
      )
    }
  }

  const rejectSelected = async () => {
    if (selectedCandidates.length === 0) return
    const ids = [...selectedCandidates]
    try {
      await runPool(
        ids.map((id) => () => rejectReview(id, 'batch rejected in review panel')),
        4,
      )
      message.success(
        t('v3.namespace.pages.graph.review.batchRejected', { count: ids.length }),
      )
      setSelectedCandidates([])
      await loadReviews()
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.review.batchRejectFailed'),
      )
    }
  }

  const edgeName = (typeId: unknown) =>
    edges.find((edge) => edge.edge_id === Number(typeId))?.name ?? `#${String(typeId)}`

  const activePublicId = reviews[Math.min(activeIndex, Math.max(reviews.length - 1, 0))]?.public_id

  return (
    <div className="flex flex-col gap-4" data-review-filters={JSON.stringify(filters)}>
      <Card
        title={t('v3.namespace.pages.graph.review.candidatesTitle')}
        extra={
          <Space>
            <Button onClick={() => setSelectedCandidates(reviews.map((item) => item.public_id))}>
              {t('v3.namespace.pages.graph.review.selectAll')}
            </Button>
            <Button
              type="primary"
              disabled={selectedCandidates.length === 0}
              onClick={() => void publishSelected()}
            >
              {t('v3.namespace.pages.graph.review.batchApprove', {
                count: selectedCandidates.length,
              })}
            </Button>
            <Button
              danger
              disabled={selectedCandidates.length === 0}
              onClick={() => void rejectSelected()}
            >
              {t('v3.namespace.pages.graph.review.batchReject')}
            </Button>
          </Space>
        }
      >
        <Space wrap className="mb-3">
          <Select
            allowClear
            placeholder={t('v3.namespace.pages.graph.review.typeAll')}
            style={{ width: 130 }}
            value={targetType}
            onChange={(value: 'entity' | 'relation' | undefined) => setTargetType(value)}
            options={[
              { value: 'entity', label: t('v3.namespace.pages.graph.review.entity') },
              { value: 'relation', label: t('v3.namespace.pages.graph.review.relation') },
            ]}
          />
          <InputNumber
            min={0}
            max={1}
            step={0.05}
            placeholder={t('v3.namespace.pages.graph.review.minConfidence')}
            value={minConfidence}
            onChange={(value) => setMinConfidence(value ?? null)}
          />
          <InputNumber
            min={0}
            max={1}
            step={0.05}
            placeholder={t('v3.namespace.pages.graph.review.maxConfidence')}
            value={maxConfidence}
            onChange={(value) => setMaxConfidence(value ?? null)}
          />
          <Select
            style={{ width: 120 }}
            value={limit}
            onChange={setLimit}
            options={[
              { value: 50, label: t('v3.namespace.pages.graph.review.limit50') },
              { value: 100, label: t('v3.namespace.pages.graph.review.limit100') },
              { value: 200, label: t('v3.namespace.pages.graph.review.limit200') },
            ]}
          />
          <span className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.review.summary', { count: reviews.length })}
          </span>
        </Space>
        <Table
          rowKey="public_id"
          size="small"
          loading={loading}
          dataSource={reviews}
          pagination={false}
          scroll={{ y: 460 }}
          rowClassName={(row) =>
            row.public_id === activePublicId ? 'bg-[var(--color-primary-bg)]' : ''
          }
          rowSelection={{
            selectedRowKeys: selectedCandidates,
            onChange: (keys) => setSelectedCandidates(keys as string[]),
          }}
          onRow={(row) => ({
            onClick: () => {
              const index = reviews.findIndex((item) => item.public_id === row.public_id)
              if (index >= 0) setActiveIndex(index)
            },
          })}
          columns={[
            {
              title: t('v3.namespace.pages.graph.common.type'),
              dataIndex: 'target_type',
              width: 64,
              render: (value: string) =>
                value === 'entity'
                  ? t('v3.namespace.pages.graph.review.entity')
                  : t('v3.namespace.pages.graph.review.relation'),
            },
            {
              title: t('v3.namespace.pages.graph.review.content'),
              render: (_, row) => {
                const payload = row.payload
                if (row.target_type === 'entity') {
                  return String(payload.name ?? '')
                }
                return `${String(payload.subject_name ?? '')} → ${edgeName(payload.type_id)} → ${String(
                  payload.object_name ?? '',
                )}`
              },
            },
            {
              title: t('v3.namespace.pages.graph.review.confidence'),
              dataIndex: 'confidence',
              width: 72,
              render: (value: number | null) => (value === null ? '-' : value.toFixed(2)),
            },
            {
              title: t('v3.namespace.pages.graph.review.evidenceText'),
              render: (_, row) => (
                <div className="flex flex-col gap-1">
                  {row.evidence.length === 0 ? (
                    <span className="text-small text-[var(--color-text-tertiary)]">
                      {t('v3.namespace.pages.graph.review.noEvidence')}
                    </span>
                  ) : (
                    row.evidence.map((evidence) => (
                      <div
                        key={evidence.public_id}
                        className={`rounded p-1 text-small ${
                          focusedEvidence && row.public_id === activePublicId
                            ? 'bg-[var(--color-primary-bg)]'
                            : 'bg-[var(--color-bg-page)]'
                        }`}
                      >
                        {evidence.content}
                        {evidence.page === null ? null : (
                          <span className="ml-2 text-[var(--color-text-tertiary)]">
                          {t('v3.namespace.pages.graph.common.pageNumber', {
                            page: evidence.page,
                          })}
                        </span>
                        )}
                      </div>
                    ))
                  )}
                </div>
              ),
            },
            {
              title: t('v3.namespace.pages.graph.common.actions'),
              width: 100,
              render: (_, row) => (
                <Space>
                  <a onClick={() => void decide(row.public_id, true)}>
                    {t('v3.namespace.pages.graph.review.approve')}
                  </a>
                  <a
                    className="text-[var(--color-danger)]"
                    onClick={() => void decide(row.public_id, false)}
                  >
                    {t('v3.namespace.pages.graph.review.reject')}
                  </a>
                </Space>
              ),
            },
          ]}
          locale={{
            emptyText: <Empty description={t('v3.namespace.pages.graph.review.noCandidates')} />,
          }}
        />
      </Card>

      <Card
        title={t('v3.namespace.pages.graph.review.sourceDocs')}
        extra={
          <Space>
            <Upload showUploadList={false} customRequest={upload}>
              <Button>{t('v3.namespace.pages.graph.review.uploadDocument')}</Button>
            </Upload>
            <Button onClick={() => void load()}>
              {t('v3.namespace.pages.graph.review.refresh')}
            </Button>
          </Space>
        }
      >
        {documents.length === 0 ? (
          <Empty description={t('v3.namespace.pages.graph.review.noSourceDocs')} />
        ) : (
          <Checkbox.Group
            value={selectedDocs}
            onChange={(values) => setSelectedDocs(values as string[])}
          >
            <Space direction="vertical">
              {documents.map((node) => (
                <Checkbox key={node.id} value={node.document_id as string}>
                  {node.name}
                </Checkbox>
              ))}
            </Space>
          </Checkbox.Group>
        )}
        <p className="mt-3 text-small text-[var(--color-text-tertiary)]">
          {t('v3.namespace.pages.graph.review.extractionHint')}
        </p>
        <Button type="primary" className="mt-3" onClick={() => void startExtraction()}>
          {t('v3.namespace.pages.graph.review.startExtraction')}
        </Button>
      </Card>

      <Card title={t('v3.namespace.pages.graph.review.extractionTasks')}>
        <Table
          rowKey="public_id"
          size="small"
          loading={loading}
          dataSource={runs}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: t('v3.namespace.pages.graph.common.status'),
              dataIndex: 'status',
              render: (value: string) => (
                <Tag
                  color={
                    value === 'succeeded'
                      ? 'green'
                      : value === 'failed'
                        ? 'red'
                        : value === 'running'
                          ? 'blue'
                          : 'default'
                  }
                >
                  {statusLabel(value)}
                </Tag>
              ),
            },
            {
              title: t('v3.namespace.pages.graph.review.progress'),
              render: (_, row) => `${row.block_done}/${row.block_total}`,
            },
            {
              title: t('v3.namespace.pages.graph.review.error'),
              dataIndex: 'error',
              render: (value: string) => value || '-',
            },
            {
              title: t('v3.namespace.pages.graph.review.createdAt'),
              dataIndex: 'created_at',
            },
          ]}
        />
      </Card>
    </div>
  )
}

async function runPool<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const results: T[] = []
  let next = 0
  const worker = async () => {
    while (next < tasks.length) {
      const index = next
      next += 1
      results[index] = await tasks[index]!()
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()))
  return results
}
