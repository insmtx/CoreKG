import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  InputNumber,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
} from 'antd'
import type { UploadProps } from 'antd'
import { useTranslation } from 'react-i18next'
import type {
  CandidateDetailDto,
  CandidateEvidenceDto,
  CandidateLinkKindDto,
  CandidateStatusDto,
  CandidateTargetTypeDto,
  EvidenceSpan,
  ExtractionRunResponse,
  ExtractionTriggerRequest,
} from '@corekg/contracts'
import { codePointLength, codePointSlice, locateQuote, verifyEvidenceSpan } from '@corekg/contracts'
import {
  approveReview,
  batchPublish,
  getCandidate,
  getExtraction,
  getGraph,
  listExtractionCandidates,
  listExtractions,
  listGraphDocuments,
  listReviews,
  rejectReview,
  triggerExtraction,
  uploadGraphDocument,
  type GraphDocumentNode,
  type GraphEdge,
  type ReviewCandidate,
  type ReviewFilters,
} from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'
import { statusLabel } from '../../status'
import { PublishRecordsSection } from './PublishRecordsSection'
import { ReviewCandidateModal } from './ReviewCandidateModal'
import { ReviewRunDetail } from './ReviewRunDetail'

const K = 'v3.namespace.pages.graph.review'
const TARGET_TYPES: CandidateTargetTypeDto[] = ['entity', 'relation', 'fact', 'event']
const STATUSES: CandidateStatusDto[] = ['proposed', 'under_review', 'conflicted', 'published', 'rejected']

/** Locate a span's quote inside an evidence passage by Code Point offsets. */
function locateSpan(
  content: string,
  spans: EvidenceSpan[],
): { start: number; end: number; quote: string } | null {
  for (const span of spans) {
    const verified = verifyEvidenceSpan({
      passageContent: content,
      quote: span.quote,
      startOffset: span.start_offset,
      endOffset: span.end_offset,
    })
    if (verified.ok) {
      return { start: verified.start_offset, end: verified.end_offset, quote: span.quote }
    }
    const start = locateQuote(content, span.quote)
    if (start !== null) {
      return { start, end: start + codePointLength(span.quote), quote: span.quote }
    }
  }
  return null
}

/** Evidence passage with the quoted span highlighted (never UTF-16 slicing). */
function EvidenceItem(props: {
  evidence: CandidateEvidenceDto
  spans: EvidenceSpan[]
  highlighted: boolean
}) {
  const { evidence, spans, highlighted } = props
  const { t } = useTranslation('pages')
  const located = locateSpan(evidence.content, spans)
  return (
    <div
      className={`rounded p-2 text-small ${
        highlighted ? 'bg-[var(--color-primary-bg)]' : 'bg-[var(--color-bg-page)]'
      }`}
      data-evidence-id={evidence.public_id}
    >
      {located === null ? (
        <span>{evidence.content}</span>
      ) : (
        <span>
          {codePointSlice(evidence.content, 0, located.start)}
          <mark>{codePointSlice(evidence.content, located.start, located.end)}</mark>
          {codePointSlice(evidence.content, located.end, codePointLength(evidence.content))}
        </span>
      )}
      <div className="mt-1 flex flex-wrap gap-2 text-[var(--color-text-tertiary)]">
        <span>
          {evidence.page === null
            ? t(`${K}.pageUnknown`)
            : t('v3.namespace.pages.graph.common.pageNumber', { page: evidence.page })}
        </span>
        {evidence.document_id !== null && <span>{evidence.document_id}</span>}
        {located !== null && (
          <>
            <span>「{located.quote}」</span>
            <span>[{located.start}, {located.end})</span>
          </>
        )}
      </div>
    </div>
  )
}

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
  const [runs, setRuns] = useState<ExtractionRunResponse[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [runDetail, setRunDetail] = useState<ExtractionRunResponse | null>(null)
  const [modelProfileId, setModelProfileId] = useState('')
  const [promptVersion, setPromptVersion] = useState('')
  const [maxInputChars, setMaxInputChars] = useState<number | null>(null)
  const [candidateSource, setCandidateSource] = useState<'queue' | 'run'>('queue')
  const [reviews, setReviews] = useState<ReviewCandidate[]>([])
  const [candidateDetail, setCandidateDetail] = useState<CandidateDetailDto | null>(null)
  const [editingCandidate, setEditingCandidate] = useState<CandidateDetailDto | null>(null)
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [focusedEvidence, setFocusedEvidence] = useState(false)
  const [loading, setLoading] = useState(true)
  const [preventSelfReview, setPreventSelfReview] = useState(false)
  const [status, setStatus] = useState<CandidateStatusDto>('proposed')
  const [targetType, setTargetType] = useState<CandidateTargetTypeDto | undefined>()
  const [hasValidationErrors, setHasValidationErrors] = useState<boolean | undefined>()
  const [minConfidence, setMinConfidence] = useState<number | null>(null)
  const [maxConfidence, setMaxConfidence] = useState<number | null>(null)
  const [limit, setLimit] = useState(100)

  const filters: ReviewFilters = {
    status,
    ...(targetType === undefined ? {} : { target_type: targetType }),
    ...(hasValidationErrors === undefined ? {} : { has_validation_errors: hasValidationErrors }),
    // Confidence filters only apply to the review queue; the run candidate list
    // has no confidence params, so don't advertise them in run mode (M1).
    ...(candidateSource === 'queue' && minConfidence !== null ? { min_confidence: minConfidence } : {}),
    ...(candidateSource === 'queue' && maxConfidence !== null ? { max_confidence: maxConfidence } : {}),
    limit,
  }

  const loadCandidates = useCallback(async () => {
    try {
      let items: ReviewCandidate[]
      if (candidateSource === 'run' && selectedRunId !== null) {
        const page = await listExtractionCandidates(selectedRunId, {
          status,
          ...(targetType === undefined ? {} : { target_type: targetType }),
          ...(hasValidationErrors === undefined ? {} : { has_validation_errors: hasValidationErrors }),
          limit,
        })
        items = page.items.map((item) => ({ ...item, publications: [] }))
      } else {
        const page = await listReviews(graphId, {
          status,
          ...(targetType === undefined ? {} : { target_type: targetType }),
          ...(hasValidationErrors === undefined ? {} : { has_validation_errors: hasValidationErrors }),
          ...(minConfidence === null ? {} : { min_confidence: minConfidence }),
          ...(maxConfidence === null ? {} : { max_confidence: maxConfidence }),
          limit,
        })
        items = page.items
      }
      setReviews(items)
      setActiveIndex((index) => Math.min(index, Math.max(items.length - 1, 0)))
      setSelectedCandidates((current) =>
        current.filter((id) => items.some((item) => item.public_id === id)),
      )
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t(`${K}.loadCandidatesFailed`),
      )
    }
  }, [candidateSource, selectedRunId, graphId, status, targetType, hasValidationErrors, minConfidence, maxConfidence, limit, message, t])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [docPage, runPage, graph] = await Promise.all([
        listGraphDocuments(namespaceId),
        listExtractions(graphId),
        getGraph(graphId),
      ])
      setDocuments(docPage.items.filter((node) => !node.is_dir && node.document_id !== null))
      setRuns(runPage.items)
      setPreventSelfReview(graph.prevent_self_review === true)
      await loadCandidates()
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t(`${K}.loadDataFailed`),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, loadCandidates, message, namespaceId, t])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setActiveIndex(0)
    setFocusedEvidence(false)
  }, [status, targetType, hasValidationErrors, minConfidence, maxConfidence, limit, candidateSource, selectedRunId])

  const activePublicId = reviews[Math.min(activeIndex, Math.max(reviews.length - 1, 0))]?.public_id

  // Selected candidate full detail (publications / validation / evidence).
  useEffect(() => {
    if (activePublicId === undefined) {
      setCandidateDetail(null)
      return
    }
    let cancelled = false
    getCandidate(activePublicId)
      .then((detail) => {
        if (!cancelled) setCandidateDetail(detail)
      })
      .catch(() => {
        if (!cancelled) setCandidateDetail(null)
      })
    return () => {
      cancelled = true
    }
  }, [activePublicId])

  const openRun = async (runId: string) => {
    setSelectedRunId(runId)
    try {
      setRunDetail(await getExtraction(runId))
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t(`${K}.loadRunFailed`),
      )
    }
  }

  const refreshRun = async () => {
    if (selectedRunId === null) return
    try {
      setRunDetail(await getExtraction(selectedRunId))
      setRuns((await listExtractions(graphId)).items)
    } catch {
      // keep the last detail on transient refresh failure
    }
  }

  const upload: UploadProps['customRequest'] = (options) => {
    const file = options.file as File
    uploadGraphDocument(namespaceId, file, (progress) => options.onProgress?.(progress))
      .then(async (result) => {
        options.onSuccess?.(result)
        message.success(
          t(`${K}.uploaded`, {
            title: result.document.title,
            status: statusLabel(result.parse_status),
          }),
        )
        await load()
      })
      .catch((error: unknown) => {
        options.onError?.(error instanceof Error ? error : new Error(String(error)))
        message.error(
          error instanceof Error ? error.message : t(`${K}.uploadFailed`),
        )
      })
  }

  const startExtraction = async () => {
    try {
      const input: ExtractionTriggerRequest = {
        ...(selectedDocs.length === 0 ? {} : { document_ids: selectedDocs }),
        ...(modelProfileId.trim() === '' ? {} : { model_profile_id: modelProfileId.trim() }),
        ...(promptVersion.trim() === '' ? {} : { prompt_version: promptVersion.trim() }),
        ...(maxInputChars === null ? {} : { max_input_chars: maxInputChars }),
      }
      const result = await triggerExtraction(graphId, input)
      if (result.items.length === 0) {
        message.warning(t(`${K}.noParsedDocs`))
      } else {
        message.success(t(`${K}.queued`, { count: result.items.length }))
      }
      await load()
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t(`${K}.triggerFailed`),
      )
    }
  }

  const reviewErrorMessage = (error: unknown, fallback: string): string => {
    if (error instanceof HttpError) {
      if (error.code === 'self_review_forbidden') return t(`${K}.selfReviewForbidden`)
      if (error.code === 'reviewer_role_required') return t(`${K}.reviewerRoleRequired`)
      if (error.code === 'candidate_validation_failed') return t(`${K}.candidateValidationFailed`)
    }
    return error instanceof Error ? error.message : fallback
  }

  const decide = useCallback(
    async (candidateId: string, approve: boolean) => {
      try {
        if (approve) {
          const result = await approveReview(candidateId, 'approved in review panel')
          message.success(
            t(`${K}.approved`, { decision: statusLabel(result.decision) }),
          )
          await props.onGraphChanged?.(result.target_public_id ?? undefined)
        } else {
          await rejectReview(candidateId, 'rejected in review panel')
          message.success(t(`${K}.rejected`))
        }
        await loadCandidates()
      } catch (error) {
        message.error(reviewErrorMessage(error, t(`${K}.actionFailed`)))
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loadCandidates, message, props.onGraphChanged, t],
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
      message.success(t(`${K}.batchSubmitted`, { count: selectedCandidates.length }))
      setSelectedCandidates([])
      await props.onGraphChanged?.()
      await loadCandidates()
    } catch (error) {
      message.error(reviewErrorMessage(error, t(`${K}.batchPublishFailed`)))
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
      message.success(t(`${K}.batchRejected`, { count: ids.length }))
      setSelectedCandidates([])
      await loadCandidates()
    } catch (error) {
      message.error(reviewErrorMessage(error, t(`${K}.batchRejectFailed`)))
    }
  }

  const edgeName = (typeId: unknown) =>
    edges.find((edge) => edge.edge_id === Number(typeId))?.name ?? `#${String(typeId)}`

  const candidateSummary = (row: ReviewCandidate) => {
    const payload = row.payload
    if (row.target_type === 'entity') return String(payload.name ?? '')
    if (row.target_type === 'relation') {
      return `${String(payload.subject_name ?? '')} → ${String(payload.type ?? edgeName(payload.type_id))} → ${String(payload.object_name ?? '')}`
    }
    if (row.target_type === 'fact') {
      return `${String(payload.subject_name ?? '')} · ${String(payload.predicate ?? '')}`
    }
    return `${String(payload.subject_name ?? '')} · ${String(payload.event_type ?? '')}`
  }

  const refreshAfterEdit = async () => {
    await loadCandidates()
    if (activePublicId !== undefined) {
      try {
        setCandidateDetail(await getCandidate(activePublicId))
      } catch {
        // detail refresh is best-effort
      }
    }
  }

  return (
    <div className="flex flex-col gap-4" data-review-filters={JSON.stringify(filters)}>
      <Card
        title={t(`${K}.candidatesTitle`)}
        extra={
          <Space>
            <Button onClick={() => setSelectedCandidates(reviews.map((item) => item.public_id))}>
              {t(`${K}.selectAll`)}
            </Button>
            <Button
              type="primary"
              disabled={selectedCandidates.length === 0}
              onClick={() => void publishSelected()}
            >
              {t(`${K}.batchApprove`, { count: selectedCandidates.length })}
            </Button>
            <Button
              danger
              disabled={selectedCandidates.length === 0}
              onClick={() => void rejectSelected()}
            >
              {t(`${K}.batchReject`)}
            </Button>
          </Space>
        }
      >
        {preventSelfReview && (
          <Alert className="mb-3" type="warning" showIcon message={t(`${K}.selfReviewWarning`)} />
        )}
        <Space wrap className="mb-3">
          <Segmented
            value={candidateSource}
            onChange={(value) => setCandidateSource(value as 'queue' | 'run')}
            options={[
              { value: 'queue', label: t(`${K}.queueView`) },
              { value: 'run', label: t(`${K}.byRunView`) },
            ]}
            aria-label={t(`${K}.candidateSourceToggle`)}
          />
          <Select
            style={{ width: 140 }}
            value={status}
            onChange={setStatus}
            options={STATUSES.map((item) => ({ value: item, label: statusLabel(item) }))}
            aria-label={t(`${K}.statusFilter`)}
          />
          <Select
            allowClear
            placeholder={t(`${K}.typeAll`)}
            style={{ width: 130 }}
            value={targetType}
            onChange={setTargetType}
            options={TARGET_TYPES.map((item) => ({ value: item, label: t(`${K}.${item}`) }))}
          />
          <Select
            allowClear
            placeholder={t(`${K}.validationErrorsFilter`)}
            style={{ width: 150 }}
            value={hasValidationErrors}
            onChange={setHasValidationErrors}
            options={[
              { value: true, label: t(`${K}.hasErrors`) },
              { value: false, label: t(`${K}.noErrors`) },
            ]}
          />
          {candidateSource === 'queue' && (
            <>
              <InputNumber
                min={0}
                max={1}
                step={0.05}
                placeholder={t(`${K}.minConfidence`)}
                value={minConfidence}
                onChange={(value) => setMinConfidence(value ?? null)}
              />
              <InputNumber
                min={0}
                max={1}
                step={0.05}
                placeholder={t(`${K}.maxConfidence`)}
                value={maxConfidence}
                onChange={(value) => setMaxConfidence(value ?? null)}
              />
            </>
          )}
          <Select
            style={{ width: 120 }}
            value={limit}
            onChange={setLimit}
            options={[
              { value: 50, label: t(`${K}.limit50`) },
              { value: 100, label: t(`${K}.limit100`) },
              { value: 200, label: t(`${K}.limit200`) },
            ]}
          />
          <span className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.summary`, { count: reviews.length })}
          </span>
        </Space>
        {candidateSource === 'run' && selectedRunId === null && (
          <Alert className="mb-3" type="info" showIcon message={t(`${K}.selectRunFirst`)} />
        )}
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
              width: 72,
              render: (value: CandidateTargetTypeDto) => t(`${K}.${value}`),
            },
            {
              title: t(`${K}.content`),
              render: (_, row) => candidateSummary(row),
            },
            {
              title: t(`${K}.confidence`),
              dataIndex: 'confidence',
              width: 72,
              render: (value: number | null) => (value === null ? '-' : value.toFixed(2)),
            },
            {
              title: t(`${K}.validationErrorsTitle`),
              dataIndex: 'validation_errors',
              width: 80,
              render: (value: ReviewCandidate['validation_errors']) =>
                value.length === 0 ? '-' : <Tag color="red">{value.length}</Tag>,
            },
            {
              title: t('v3.namespace.pages.graph.common.actions'),
              width: 140,
              render: (_, row) => (
                <Space>
                  <a onClick={() => void decide(row.public_id, true)}>{t(`${K}.approve`)}</a>
                  <a
                    className="text-[var(--color-danger)]"
                    onClick={() => void decide(row.public_id, false)}
                  >
                    {t(`${K}.reject`)}
                  </a>
                  <a onClick={() => setEditingCandidate(row)}>{t(`${K}.editCandidate`)}</a>
                </Space>
              ),
            },
          ]}
          locale={{
            emptyText: <Empty description={t(`${K}.noCandidates`)} />,
          }}
        />

        {candidateDetail !== null && (
          <div className="mt-3 flex flex-col gap-2 rounded bg-[var(--color-bg-page)] p-3" data-candidate-detail={candidateDetail.public_id}>
            <div className="flex items-center">
              <Typography.Text strong>{t(`${K}.candidateDetail`)}</Typography.Text>
              <Button size="small" className="ml-auto" onClick={() => setEditingCandidate(candidateDetail)}>
                {t(`${K}.editCandidate`)}
              </Button>
            </div>
            {candidateDetail.validation_errors.length > 0 && (
              <Alert
                type="error"
                showIcon
                message={t(`${K}.validationErrorsTitle`)}
                description={
                  <ul className="flex flex-col gap-1">
                    {candidateDetail.validation_errors.map((item, index) => (
                      <li key={index}>
                        <Tag color="red">{item.code}</Tag>
                        {item.field !== undefined && item.field !== '' ? `${item.field}: ` : ''}
                        {item.message ?? ''}
                        {item.rule_kind !== undefined ? ` (${item.rule_kind})` : ''}
                      </li>
                    ))}
                  </ul>
                }
              />
            )}
            <div className="flex flex-col gap-1">
              <Typography.Text type="secondary">{t(`${K}.evidenceText`)}</Typography.Text>
              {candidateDetail.evidence.length === 0 ? (
                <span className="text-small text-[var(--color-text-tertiary)]">{t(`${K}.noEvidence`)}</span>
              ) : (
                candidateDetail.evidence.map((evidence) => (
                  <EvidenceItem
                    key={evidence.public_id}
                    evidence={evidence}
                    spans={candidateDetail.evidence_spans}
                    highlighted={focusedEvidence}
                  />
                ))
              )}
            </div>
            {candidateDetail.publications.length > 0 && (
              <div className="flex flex-col gap-1">
                <Typography.Text type="secondary">{t(`${K}.publications`)}</Typography.Text>
                <Table
                  rowKey={(row) => `${row.target_public_id}-${row.created_at}`}
                  size="small"
                  dataSource={candidateDetail.publications}
                  pagination={false}
                  columns={[
                    {
                      title: t('v3.namespace.pages.graph.common.type'),
                      dataIndex: 'target_type',
                      render: (value: CandidateTargetTypeDto) => t(`${K}.${value}`),
                    },
                    {
                      title: t(`${K}.targetPublicId`),
                      dataIndex: 'target_public_id',
                      render: (value: string) => <code>{value}</code>,
                    },
                    {
                      title: t(`${K}.linkKindLabel`),
                      dataIndex: 'link_kind',
                      render: (value: CandidateLinkKindDto) => <Tag>{t(`${K}.linkKind.${value}`)}</Tag>,
                    },
                    {
                      title: t(`${K}.publishRecordId`),
                      dataIndex: 'publish_record_public_id',
                      render: (value: string | null) => value ?? '-',
                    },
                    { title: t(`${K}.createdAt`), dataIndex: 'created_at' },
                  ]}
                />
              </div>
            )}
          </div>
        )}
      </Card>

      <Card
        title={t(`${K}.sourceDocs`)}
        extra={
          <Space>
            <Upload showUploadList={false} customRequest={upload}>
              <Button>{t(`${K}.uploadDocument`)}</Button>
            </Upload>
            <Button onClick={() => void load()}>{t(`${K}.refresh`)}</Button>
          </Space>
        }
      >
        {documents.length === 0 ? (
          <Empty description={t(`${K}.noSourceDocs`)} />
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
          {t(`${K}.extractionHint`)}
        </p>
        <Space wrap className="mt-3">
          <Input
            style={{ width: 180 }}
            placeholder={t(`${K}.modelProfile`)}
            value={modelProfileId}
            onChange={(e) => setModelProfileId(e.target.value)}
            aria-label={t(`${K}.modelProfile`)}
          />
          <Input
            style={{ width: 150 }}
            placeholder={t(`${K}.promptVersion`)}
            value={promptVersion}
            onChange={(e) => setPromptVersion(e.target.value)}
            aria-label={t(`${K}.promptVersion`)}
          />
          <InputNumber
            min={1}
            max={2000000}
            placeholder={t(`${K}.maxInputChars`)}
            value={maxInputChars}
            onChange={(value) => setMaxInputChars(value ?? null)}
            aria-label={t(`${K}.maxInputChars`)}
          />
          <Button type="primary" onClick={() => void startExtraction()}>
            {t(`${K}.startExtraction`)}
          </Button>
        </Space>
      </Card>

      <Card title={t(`${K}.extractionTasks`)}>
        <Table
          rowKey="public_id"
          size="small"
          loading={loading}
          dataSource={runs}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          onRow={(row) => ({
            onClick: () => void openRun(row.public_id),
          })}
          columns={[
            { title: t(`${K}.documentTitle`), dataIndex: 'document_title' },
            {
              title: t('v3.namespace.pages.graph.common.status'),
              dataIndex: 'status',
              render: (value: string) => (
                <Tag
                  color={
                    value === 'succeeded' ? 'green'
                      : value === 'failed' ? 'red'
                        : value === 'budget_exceeded' ? 'orange'
                          : value === 'running' ? 'blue'
                            : 'default'
                  }
                >
                  {statusLabel(value)}
                </Tag>
              ),
            },
            {
              title: t(`${K}.progress`),
              render: (_, row) => `${row.block_done}/${row.block_total}`,
            },
            { title: t(`${K}.retryCount`), dataIndex: 'retry_count', width: 72 },
            { title: t(`${K}.error`), dataIndex: 'error', render: (value: string) => value || '-' },
            { title: t(`${K}.createdAt`), dataIndex: 'created_at' },
            {
              title: t('v3.namespace.pages.graph.common.actions'),
              key: 'actions',
              width: 120,
              render: (_, row) => (
                <Space>
                  <a onClick={() => void openRun(row.public_id)}>{t(`${K}.runDetail`)}</a>
                  <a
                    onClick={() => {
                      setSelectedRunId(row.public_id)
                      setCandidateSource('run')
                    }}
                  >
                    {t(`${K}.viewRunCandidates`)}
                  </a>
                </Space>
              ),
            },
          ]}
        />
        {runDetail !== null && (
          <div className="mt-3">
            <ReviewRunDetail run={runDetail} onRetried={refreshRun} />
          </div>
        )}
      </Card>

      <Card title={t(`${K}.publishRecords`)}>
        <PublishRecordsSection
          graphId={graphId}
          onRestored={async () => {
            await props.onGraphChanged?.()
            await loadCandidates()
          }}
        />
      </Card>

      <ReviewCandidateModal
        candidate={editingCandidate}
        onClose={() => setEditingCandidate(null)}
        onSaved={refreshAfterEdit}
      />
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
