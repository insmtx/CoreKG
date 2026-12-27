import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Modal,
  Select,
  Skeleton,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type {
  EntityOperationChangeActionDto,
  EntityOperationDetail,
  EntityOperationRevertResult,
  EntityOperationSummary,
  ResolutionCandidate,
  ResolutionCandidateStatusDto,
  ResolutionEntitySummary,
} from '@corekg/contracts'
import {
  generateResolutions,
  getEntityOperation,
  listEntityOperations,
  listResolutionCandidates,
  mergeResolutionCandidate,
  rejectResolutionCandidate,
  revertEntityOperation,
  splitEntity,
} from '@/api/v3/domains/resolution'
import {
  getNode,
  listEntityEvents,
  listEntityFacts,
  listNodeAliases,
} from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { statusLabel } from '../../status'
import { graphPath } from './paths'

const K = 'v3.namespace.pages.graph.resolution'

type Translate = TFunction<'pages'>

function operationTypeLabel(t: Translate, type: EntityOperationSummary['operation_type']): string {
  const keys = {
    merge: `${K}.opMerge`,
    split: `${K}.opSplit`,
    revert_merge: `${K}.opRevertMerge`,
    revert_split: `${K}.opRevertSplit`,
  } as const
  return t(keys[type])
}

function operationStatusLabel(t: Translate, status: EntityOperationSummary['status']): string {
  const keys = {
    completed: `${K}.opStatus.completed`,
    reverted: `${K}.opStatus.reverted`,
    partially_reverted: `${K}.opStatus.partiallyReverted`,
  } as const
  return t(keys[status])
}

function changeActionLabel(t: Translate, action: EntityOperationChangeActionDto): string {
  const keys = {
    merge: `${K}.changeAction.merge`,
    create: `${K}.changeAction.create`,
    restore: `${K}.changeAction.restore`,
    retarget: `${K}.changeAction.retarget`,
    deprecate: `${K}.changeAction.deprecate`,
    conflict: `${K}.changeAction.conflict`,
    migrate: `${K}.changeAction.migrate`,
    drop: `${K}.changeAction.drop`,
    skip: `${K}.changeAction.skip`,
  } as const
  return t(keys[action])
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString()
}

/** Every attempt gets a fresh key; a replay of the SAME key returns the recorded result. */
function newKey(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

type FieldDiff = Record<string, { expected: unknown; actual: unknown }>

/** Persisted revert results are opaque JSON; only a well-formed `diff` object is rendered. */
function extractDiff(value: unknown): FieldDiff {
  if (typeof value !== 'object' || value === null) return {}
  return asFieldDiff((value as Record<string, unknown>).diff)
}

/** Conflict diffs are already field → {expected, actual} maps. */
function asFieldDiff(value: unknown): FieldDiff {
  return typeof value === 'object' && value !== null ? (value as FieldDiff) : {}
}

interface ConflictView {
  targetPublicId: string
  diff: FieldDiff
}

/** Reads the opaque `revert_summary.conflicts` projection without trusting its shape. */
function conflictsOf(value: unknown): ConflictView[] {
  if (typeof value !== 'object' || value === null) return []
  const conflicts = (value as Record<string, unknown>).conflicts
  if (!Array.isArray(conflicts)) return []
  return conflicts.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return []
    const record = item as Record<string, unknown>
    const target = record.target
    const targetPublicId =
      typeof target === 'object' && target !== null
        ? String((target as Record<string, unknown>).target_public_id ?? '')
        : ''
    return [{ targetPublicId, diff: asFieldDiff(record.diff) }]
  })
}

function DiffView(props: { diff: FieldDiff }) {
  const { t } = useTranslation('pages')
  const entries = Object.entries(props.diff)
  if (entries.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      {entries.map(([field, entry]) => (
        <div key={field} className="rounded bg-[var(--color-bg-page)] p-2 text-small">
          <Typography.Text strong>{field}</Typography.Text>
          <div className="mt-1 flex flex-col gap-1">
            <span>
              {t(`${K}.expected`)}: <code>{JSON.stringify(entry.expected)}</code>
            </span>
            <span>
              {t(`${K}.actual`)}: <code>{JSON.stringify(entry.actual)}</code>
            </span>
          </div>
        </div>
      ))}
    </div>
  )
}

export function ResolutionCenterPage() {
  const routeParams = useParams<{ id: string }>()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const namespaceId = routeParams.id ?? currentNamespaceId() ?? ''
  const graphId = params.get('id') ?? ''
  const entityFilter = params.get('entity')
  const { t } = useTranslation('pages')
  const { message } = App.useApp()

  const [tab, setTab] = useState(entityFilter === null ? 'candidates' : 'history')
  const [status, setStatus] = useState<ResolutionCandidateStatusDto>('proposed')
  const [candidates, setCandidates] = useState<ResolutionCandidate[]>([])
  const [operations, setOperations] = useState<EntityOperationSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [mergeTarget, setMergeTarget] = useState<ResolutionCandidate | null>(null)
  const [rejectTarget, setRejectTarget] = useState<ResolutionCandidate | null>(null)
  const [splitTarget, setSplitTarget] = useState<string | null>(null)
  const [detail, setDetail] = useState<EntityOperationDetail | null>(null)

  const reload = useCallback(async () => {
    if (namespaceId === '') return
    setLoading(true)
    setLoadError(null)
    try {
      const [candidatePage, operationPage] = await Promise.all([
        listResolutionCandidates(namespaceId, { status }),
        listEntityOperations(
          namespaceId,
          entityFilter === null ? {} : { entity_id: entityFilter },
        ),
      ])
      setCandidates(candidatePage.items)
      setOperations(operationPage.items)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t(`${K}.loadFailed`))
    } finally {
      setLoading(false)
    }
  }, [namespaceId, status, entityFilter, t])

  useEffect(() => {
    void reload()
  }, [reload])

  const generate = async () => {
    setGenerating(true)
    try {
      await generateResolutions(graphId)
      message.success(t(`${K}.generated`))
      await reload()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.generateFailed`))
    } finally {
      setGenerating(false)
    }
  }

  const openDetail = async (operationId: string) => {
    try {
      setDetail(await getEntityOperation(operationId))
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.loadDetailFailed`))
    }
  }

  if (namespaceId === '') {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.missingId')}</div>
  }

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        {graphId !== '' && (
          <Link to={graphPath(namespaceId, 'detail', graphId)}>
            {t(`${K}.backToGraph`)}
          </Link>
        )}
        <h1 className="text-xl font-semibold">{t(`${K}.title`)}</h1>
        <Space className="v3-page-actions" wrap>
          {graphId !== '' && (
            <Button loading={generating} onClick={() => void generate()}>
              {t(`${K}.generate`)}
            </Button>
          )}
        </Space>
      </div>

      {loadError !== null && (
        <Alert
          className="mb-4"
          type="error"
          showIcon
          message={loadError}
          action={
            <Button size="small" onClick={() => void reload()}>
              {t(`${K}.retry`)}
            </Button>
          }
        />
      )}

      {loading ? (
        <Skeleton active className="p-6" />
      ) : (
        <Tabs
          activeKey={tab}
          onChange={setTab}
          items={[
            {
              key: 'candidates',
              label: t(`${K}.tabCandidates`),
              children: (
                <div className="flex flex-col gap-4">
                  <Select
                    className="w-48"
                    value={status}
                    onChange={setStatus}
                    options={[
                      { value: 'proposed', label: t(`${K}.statusProposed`) },
                      { value: 'accepted', label: t(`${K}.statusAccepted`) },
                      { value: 'rejected', label: t(`${K}.statusRejected`) },
                    ]}
                  />
                  {candidates.length === 0 ? (
                    <Empty description={t(`${K}.empty`)} />
                  ) : (
                    candidates.map((candidate) => (
                      <CandidateCard
                        key={candidate.public_id}
                        candidate={candidate}
                        onMerge={() => setMergeTarget(candidate)}
                        onReject={() => setRejectTarget(candidate)}
                        onSplit={setSplitTarget}
                      />
                    ))
                  )}
                </div>
              ),
            },
            {
              key: 'history',
              label: t(`${K}.tabHistory`),
              children:
                operations.length === 0 ? (
                  <Empty description={t(`${K}.emptyHistory`)} />
                ) : (
                  <Table
                    size="small"
                    rowKey="public_id"
                    pagination={false}
                    dataSource={operations}
                    columns={[
                      { title: t(`${K}.operationId`), dataIndex: 'public_id' },
                      {
                        title: t(`${K}.operationType`),
                        dataIndex: 'operation_type',
                        render: (value: EntityOperationSummary['operation_type']) =>
                          operationTypeLabel(t, value),
                      },
                      {
                        title: t(`${K}.operationStatus`),
                        dataIndex: 'status',
                        render: (value: EntityOperationSummary['status']) =>
                          operationStatusLabel(t, value),
                      },
                      {
                        title: t(`${K}.revertStatus`),
                        dataIndex: 'revert_status',
                        render: (value: EntityOperationSummary['revert_status']) =>
                          t(`${K}.revertState.${value}`),
                      },
                      { title: t(`${K}.reason`), dataIndex: 'reason' },
                      { title: t(`${K}.actor`), dataIndex: 'actor_public_id' },
                      {
                        title: t(`${K}.createdAt`),
                        dataIndex: 'created_at',
                        render: (value: string) => formatDate(value),
                      },
                      {
                        title: t(`${K}.actions`),
                        render: (_: unknown, record: EntityOperationSummary) => (
                          <Button size="small" onClick={() => void openDetail(record.public_id)}>
                            {t(`${K}.detail`)}
                          </Button>
                        ),
                      },
                    ]}
                  />
                ),
            },
          ]}
        />
      )}

      {mergeTarget !== null && (
        <MergeModal
          candidate={mergeTarget}
          onClose={() => setMergeTarget(null)}
          onMerged={async (canonicalPublicId) => {
            setMergeTarget(null)
            if (graphId !== '' && canonicalPublicId !== undefined) {
              navigate(
                `${graphPath(namespaceId, 'detail', graphId)}&node=${encodeURIComponent(canonicalPublicId)}`,
              )
              return
            }
            await reload()
          }}
        />
      )}
      {rejectTarget !== null && (
        <RejectModal
          candidate={rejectTarget}
          onClose={() => setRejectTarget(null)}
          onRejected={async () => {
            setRejectTarget(null)
            await reload()
          }}
        />
      )}
      {splitTarget !== null && (
        <SplitModal
          graphId={graphId}
          namespaceId={namespaceId}
          entityId={splitTarget}
          onClose={() => setSplitTarget(null)}
          onSplit={async () => {
            setSplitTarget(null)
            await reload()
          }}
        />
      )}
      <OperationDetailDrawer
        detail={detail}
        onClose={() => setDetail(null)}
        onChanged={reload}
      />
    </div>
  )
}

function CandidateCard(props: {
  candidate: ResolutionCandidate
  onMerge: () => void
  onReject: () => void
  onSplit: (entityId: string) => void
}) {
  const { t } = useTranslation('pages')
  const { candidate } = props
  const explanation = candidate.explanation
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
      <div className="flex items-center justify-between gap-2">
        <Space wrap>
          <Typography.Text strong>{candidate.entity_a}</Typography.Text>
          <Button size="small" onClick={() => props.onSplit(candidate.entity_a)}>
            {t(`${K}.split`)}
          </Button>
          <span>↔</span>
          <Typography.Text strong>{candidate.entity_b}</Typography.Text>
          <Button size="small" onClick={() => props.onSplit(candidate.entity_b)}>
            {t(`${K}.split`)}
          </Button>
          <Tag>{candidate.method}</Tag>
          <Tag color="blue">{candidate.score.toFixed(2)}</Tag>
          <Tag>{t(`${K}.status.${candidate.status}`)}</Tag>
        </Space>
        {candidate.status === 'proposed' && (
          <Space>
            <Button type="primary" onClick={props.onMerge}>
              {t(`${K}.merge`)}
            </Button>
            <Button danger onClick={props.onReject}>
              {t(`${K}.reject`)}
            </Button>
          </Space>
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        <EntitySummaryView summary={candidate.entity_a_summary} />
        <EntitySummaryView summary={candidate.entity_b_summary} />
      </div>
      {candidate.status !== 'proposed' && (
        <div className="mt-2 text-small text-[var(--color-text-secondary)]">
          {t(`${K}.decidedBy`)}: {candidate.decided_by ?? '-'} · {t(`${K}.decidedAt`)}:{' '}
          {candidate.decided_at === null ? '-' : formatDate(candidate.decided_at)} ·{' '}
          {t(`${K}.decisionReason`)}: {candidate.reason ?? '-'}
        </div>
      )}
      {explanation !== null && (
        <div className="mt-3 flex flex-col gap-2 text-small">
          <div>
            <Typography.Text strong>{t(`${K}.layers`)}</Typography.Text>
            <ul className="mt-1 flex flex-col gap-1">
              {explanation.layers.map((layer) => (
                <li key={layer.layer}>
                  <Tag>
                    L{layer.layer} {layer.method}
                  </Tag>
                  {layer.score === null ? t(`${K}.layerSkipped`) : layer.score.toFixed(2)}
                  {layer.evidence.length > 0 && (
                    <ul className="ml-4 list-disc">
                      {layer.evidence.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
          {explanation.negative_evidence.length > 0 && (
            <div>
              <Typography.Text strong>{t(`${K}.negativeEvidence`)}</Typography.Text>
              <ul className="mt-1 ml-4 list-disc">
                {explanation.negative_evidence.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {explanation.llm !== null && (
            <div>
              <Typography.Text strong>{t(`${K}.llmReason`)}</Typography.Text>
              <div className="mt-1">
                <Tag>{explanation.llm.decision}</Tag>
                {explanation.llm.confidence.toFixed(2)}
                <p>{explanation.llm.reason}</p>
                {explanation.llm.supporting_evidence.map((item) => (
                  <div key={item}>+ {item}</div>
                ))}
                {explanation.llm.contradicting_evidence.map((item) => (
                  <div key={item}>- {item}</div>
                ))}
              </div>
            </div>
          )}
          {explanation.degraded.length > 0 && (
            <div>
              <Typography.Text strong>{t(`${K}.degraded`)}</Typography.Text>
              <div className="mt-1">
                {explanation.degraded.map((item) => (
                  <Tag key={item} color="orange">
                    {item}
                  </Tag>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** One side of the candidate comparison; only public-safe summary fields. */
function EntitySummaryView(props: { summary: ResolutionEntitySummary }) {
  const { t } = useTranslation('pages')
  const { summary } = props
  const propertyEntries = Object.entries(summary.properties)
  return (
    <div className="flex flex-col gap-1 rounded border border-[var(--color-border)] p-3 text-small">
      <div className="flex items-center justify-between gap-2">
        <Typography.Text strong>{summary.name}</Typography.Text>
        <Tag>{statusLabel(summary.status)}</Tag>
      </div>
      <div className="text-[var(--color-text-tertiary)]">{summary.public_id}</div>
      <div>
        {t(`${K}.entityClass`)}: {summary.class_name}
        {summary.class_key !== null && <Tag className="ml-1">{summary.class_key}</Tag>}
      </div>
      <div>
        {t(`${K}.entityAliases`)}:{' '}
        {summary.aliases.length === 0 ? t(`${K}.noAliases`) : summary.aliases.join(', ')}
      </div>
      <div>
        {t(`${K}.entityProperties`)}:{' '}
        {propertyEntries.length === 0 ? (
          t(`${K}.noProperties`)
        ) : (
          <pre className="mt-1 rounded bg-[var(--color-bg-page)] p-2">
            {JSON.stringify(summary.properties, null, 2)}
          </pre>
        )}
      </div>
      {summary.merged_into !== null && (
        <div>
          {t(`${K}.mergedInto`)}: {summary.merged_into}
        </div>
      )}
    </div>
  )
}

function ReasonModal(props: {
  open: boolean
  title: string
  okText: string
  busy: boolean
  error: string | null
  onOk: (reason: string) => void
  onCancel: () => void
}) {
  const { t } = useTranslation('pages')
  const [reason, setReason] = useState('')
  return (
    <Modal
      open={props.open}
      title={props.title}
      okText={props.okText}
      cancelText={t(`${K}.cancel`)}
      confirmLoading={props.busy}
      okButtonProps={{ disabled: reason.trim() === '' }}
      onOk={() => props.onOk(reason.trim())}
      onCancel={props.onCancel}
      destroyOnHidden
    >
      <div className="flex flex-col gap-3">
        {props.error !== null && (
          <Alert
            type="error"
            showIcon
            message={props.error}
            action={
              <Button size="small" onClick={() => props.onOk(reason.trim())}>
                {t(`${K}.retry`)}
              </Button>
            }
          />
        )}
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.reasonLabel`)}
          <Input.TextArea
            className="mt-1"
            rows={3}
            placeholder={t(`${K}.reasonPlaceholder`)}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      </div>
    </Modal>
  )
}

function MergeModal(props: {
  candidate: ResolutionCandidate
  onClose: () => void
  onMerged: (canonicalPublicId: string | undefined) => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (reason: string) => {
    if (reason === '') return
    setBusy(true)
    setError(null)
    try {
      const result = await mergeResolutionCandidate(props.candidate.public_id, {
        reason,
        idempotency_key: newKey(),
      })
      message.success(t(`${K}.merged`))
      await props.onMerged(result.canonical_public_id)
    } catch (failure) {
      // Conflict stays in the modal: retry the SAME endpoint with a NEW key.
      setError(failure instanceof Error ? failure.message : t(`${K}.mergeFailed`))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ReasonModal
      open
      title={t(`${K}.mergeTitle`)}
      okText={t(`${K}.confirmMerge`)}
      busy={busy}
      error={error}
      onOk={(reason) => void submit(reason)}
      onCancel={props.onClose}
    />
  )
}

function RejectModal(props: {
  candidate: ResolutionCandidate
  onClose: () => void
  onRejected: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (reason: string) => {
    if (reason === '') return
    setBusy(true)
    setError(null)
    try {
      await rejectResolutionCandidate(props.candidate.public_id, reason)
      message.success(t(`${K}.rejected`))
      await props.onRejected()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t(`${K}.rejectFailed`))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ReasonModal
      open
      title={t(`${K}.rejectTitle`)}
      okText={t(`${K}.confirmReject`)}
      busy={busy}
      error={error}
      onOk={(reason) => void submit(reason)}
      onCancel={props.onClose}
    />
  )
}

function SplitModal(props: {
  graphId: string
  namespaceId: string
  entityId: string
  onClose: () => void
  onSplit: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [name, setName] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [relations, setRelations] = useState<Array<{ id: string; label: string }>>([])
  const [aliases, setAliases] = useState<Array<{ id: string; label: string }>>([])
  const [facts, setFacts] = useState<Array<{ id: string; label: string }>>([])
  const [events, setEvents] = useState<Array<{ id: string; label: string }>>([])
  const [selected, setSelected] = useState<Record<string, string[]>>({
    relations: [],
    aliases: [],
    facts: [],
    events: [],
  })

  useEffect(() => {
    const load = async () => {
      // shortcut: facts/events pickers load one 200-row page (backend cap); add pagination if entities outgrow it.
      // Without a graph id the relation picker is simply unavailable; the rest still loads.
      const [nodeResult, aliasResult, factResult, eventResult] = await Promise.allSettled([
        props.graphId === '' ? Promise.resolve(null) : getNode(props.graphId, props.entityId),
        listNodeAliases(props.entityId),
        listEntityFacts(props.namespaceId, props.entityId),
        listEntityEvents(props.namespaceId, props.entityId),
      ])
      if (nodeResult.status === 'fulfilled' && nodeResult.value !== null) {
        const node = nodeResult.value
        setRelations(
          [...node.outgoing, ...node.incoming].map((relation) => ({
            id: relation.public_id,
            label: `${relation.public_id} · ${relation.type}`,
          })),
        )
      }
      if (aliasResult.status === 'fulfilled') {
        setAliases(aliasResult.value.items.map((alias) => ({ id: alias.public_id, label: alias.alias })))
      }
      if (factResult.status === 'fulfilled') {
        setFacts(factResult.value.items.map((fact) => ({ id: fact.public_id, label: fact.predicate })))
      }
      if (eventResult.status === 'fulfilled') {
        setEvents(eventResult.value.items.map((event) => ({ id: event.public_id, label: event.event_type })))
      }
      const failed = [nodeResult, aliasResult, factResult, eventResult].find(
        (result) => result.status === 'rejected',
      )
      if (failed !== undefined && failed.status === 'rejected') {
        setError(failed.reason instanceof Error ? failed.reason.message : t(`${K}.loadSplitOptionsFailed`))
      }
    }
    void load()
  }, [props.graphId, props.namespaceId, props.entityId, t])

  const picked = (key: string): string[] => selected[key] ?? []

  const submit = async () => {
    if (name.trim() === '' || reason.trim() === '') return
    setBusy(true)
    setError(null)
    try {
      await splitEntity(props.entityId, {
        reason: reason.trim(),
        splits: [
          {
            name: name.trim(),
            ...(picked('relations').length === 0 ? {} : { relations: picked('relations') }),
            ...(picked('aliases').length === 0 ? {} : { aliases: picked('aliases') }),
            ...(picked('facts').length === 0 ? {} : { facts: picked('facts') }),
            ...(picked('events').length === 0 ? {} : { events: picked('events') }),
          },
        ],
        idempotency_key: newKey(),
      })
      message.success(t(`${K}.splitDone`))
      await props.onSplit()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t(`${K}.splitFailed`))
    } finally {
      setBusy(false)
    }
  }

  const groups: Array<{ key: string; title: string; options: Array<{ id: string; label: string }> }> = [
    { key: 'relations', title: t(`${K}.migrateRelations`), options: relations },
    { key: 'aliases', title: t(`${K}.migrateAliases`), options: aliases },
    { key: 'facts', title: t(`${K}.migrateFacts`), options: facts },
    { key: 'events', title: t(`${K}.migrateEvents`), options: events },
  ]

  return (
    <Modal
      open
      title={t(`${K}.splitTitle`)}
      okText={t(`${K}.confirmSplit`)}
      cancelText={t(`${K}.cancel`)}
      confirmLoading={busy}
      okButtonProps={{ disabled: name.trim() === '' || reason.trim() === '' }}
      onOk={() => void submit()}
      onCancel={props.onClose}
      destroyOnHidden
    >
      <div className="flex flex-col gap-3">
        {error !== null && (
          <Alert
            type="error"
            showIcon
            message={error}
            action={
              <Button size="small" onClick={() => void submit()}>
                {t(`${K}.retry`)}
              </Button>
            }
          />
        )}
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.splitNameLabel`)}
          <Input
            className="mt-1"
            placeholder={t(`${K}.splitNamePlaceholder`)}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.reasonLabel`)}
          <Input.TextArea
            className="mt-1"
            rows={2}
            placeholder={t(`${K}.reasonPlaceholder`)}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        {groups.map((group) =>
          group.options.length === 0 ? null : (
            <div key={group.key}>
              <Typography.Text strong>{group.title}</Typography.Text>
              <Checkbox.Group
                className="mt-1 flex flex-col gap-1"
                value={picked(group.key)}
                onChange={(values) =>
                  setSelected((current) => ({ ...current, [group.key]: values as string[] }))
                }
                options={group.options.map((option) => ({ value: option.id, label: option.label }))}
              />
            </div>
          ),
        )}
      </div>
    </Modal>
  )
}

function OperationDetailDrawer(props: {
  detail: EntityOperationDetail | null
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [revertOpen, setRevertOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<EntityOperationRevertResult | null>(null)
  const [lastReason, setLastReason] = useState('')
  const detail = props.detail

  useEffect(() => {
    setResult(null)
    setError(null)
    setRevertOpen(false)
  }, [detail?.public_id])

  if (detail === null) return null

  const submitRevert = async (reason: string) => {
    if (reason === '') return
    setBusy(true)
    setError(null)
    setLastReason(reason)
    try {
      const outcome = await revertEntityOperation(detail.public_id, {
        reason,
        idempotency_key: newKey(),
      })
      setResult(outcome)
      setRevertOpen(false)
      if (outcome.operation_status === 'reverted') {
        message.success(t(`${K}.revertDone`))
      } else {
        message.warning(t(`${K}.revertPartial`))
      }
      await props.onChanged()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t(`${K}.revertFailed`))
    } finally {
      setBusy(false)
    }
  }

  const summaryConflicts = conflictsOf(detail.revert_summary)

  return (
    <Drawer open width={560} title={detail.public_id} onClose={props.onClose}>
      <div className="flex flex-col gap-4">
        <Space wrap>
          <Tag>{operationTypeLabel(t, detail.operation_type)}</Tag>
          <Tag>{operationStatusLabel(t, detail.status)}</Tag>
          <Tag>{t(`${K}.revertState.${detail.revert_status}`)}</Tag>
        </Space>
        <div className="text-small text-[var(--color-text-secondary)]">
          {t(`${K}.reason`)}: {detail.reason} · {t(`${K}.actor`)}: {detail.actor_public_id ?? '-'} ·{' '}
          {t(`${K}.createdAt`)}: {formatDate(detail.created_at)}
        </div>
        <div>
          <Typography.Text strong>{t(`${K}.changes`)}</Typography.Text>
          <div className="mt-2 flex flex-col gap-3">
            {detail.changes.map((change) => {
              const resultDiff = extractDiff(change.revert_result)
              return (
                <div
                  key={`${change.target_type}:${change.target_public_id}`}
                  className="rounded border border-[var(--color-border)] p-2"
                >
                  <Space wrap>
                    <Tag>{change.target_type}</Tag>
                    <Typography.Text strong>{change.target_public_id}</Typography.Text>
                    <Tag>{changeActionLabel(t, change.action)}</Tag>
                    <Tag color={change.revert_status === 'conflict' ? 'red' : 'default'}>
                      {t(`${K}.revertState.${change.revert_status}`)}
                    </Tag>
                    <span className="text-small text-[var(--color-text-tertiary)]">
                      v{change.before_version ?? '-'} → v{change.after_version ?? '-'}
                    </span>
                  </Space>
                  <div className="mt-2">
                    <DiffView diff={change.diff} />
                  </div>
                  {Object.keys(resultDiff).length > 0 && (
                    <div className="mt-2">
                      <Typography.Text type="danger">{t(`${K}.conflicts`)}</Typography.Text>
                      <DiffView diff={resultDiff} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
        {summaryConflicts.length > 0 && (
          <div>
            <Typography.Text strong>{t(`${K}.conflicts`)}</Typography.Text>
            {summaryConflicts.map((conflict) => (
              <div key={conflict.targetPublicId} className="mt-1">
                <Typography.Text strong>{conflict.targetPublicId}</Typography.Text>
                <DiffView diff={conflict.diff} />
              </div>
            ))}
          </div>
        )}
        {result !== null && (
          <div className="flex flex-col gap-2">
            <Alert
              type={result.operation_status === 'reverted' ? 'success' : 'warning'}
              showIcon
              message={
                result.operation_status === 'reverted'
                  ? t(`${K}.revertDone`)
                  : t(`${K}.revertPartial`)
              }
            />
            {result.restored.length > 0 && (
              <div className="text-small">
                {t(`${K}.restored`)}:{' '}
                {result.restored.map((target) => target.target_public_id).join(', ')}
              </div>
            )}
            {result.conflicts.map((conflict) => (
              <div
                key={`${conflict.target.target_type}:${conflict.target.target_public_id}`}
                className="rounded border border-[var(--color-border)] p-2"
              >
                <Typography.Text strong>{conflict.target.target_public_id}</Typography.Text>
                <DiffView diff={asFieldDiff(conflict.diff)} />
              </div>
            ))}
            {result.conflicts.length > 0 && (
              <Button loading={busy} onClick={() => void submitRevert(lastReason)}>
                {t(`${K}.retry`)}
              </Button>
            )}
          </div>
        )}
        {error !== null && <Alert type="error" showIcon message={error} />}
        <Button danger loading={busy} onClick={() => setRevertOpen(true)}>
          {t(`${K}.revert`)}
        </Button>
      </div>
      <ReasonModal
        open={revertOpen}
        title={t(`${K}.revertTitle`)}
        okText={t(`${K}.confirmRevert`)}
        busy={busy}
        error={null}
        onOk={(reason) => void submitRevert(reason)}
        onCancel={() => setRevertOpen(false)}
      />
    </Drawer>
  )
}
