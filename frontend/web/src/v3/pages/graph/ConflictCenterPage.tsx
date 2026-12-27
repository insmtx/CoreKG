import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Alert, App, Button, Empty, Input, Modal, Select, Skeleton, Space, Table, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type {
  ConflictActionDto,
  ConflictCenterResponse,
  FactConflictResponse,
  FactRevisionResponse,
} from '@corekg/contracts'
import { listGraphConflicts, resolveGraphConflict } from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'
import { currentNamespaceId } from '@/v3/namespace/store'
import { statusLabel } from '../../status'
import { formatFactValue } from './NodeKnowledge'
import { graphPath } from './paths'

const K = 'v3.namespace.pages.graph.conflicts'

const ACTIONS: ConflictActionDto[] = ['keep_a', 'keep_b', 'deprecate_both', 'mark_review']

export function ConflictCenterPage() {
  const [params] = useSearchParams()
  const routeParams = useParams<{ id: string }>()
  const namespaceId = routeParams.id ?? currentNamespaceId() ?? ''
  const graphId = params.get('id') ?? ''
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [center, setCenter] = useState<ConflictCenterResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [stateChanged, setStateChanged] = useState(false)
  const [resolveTarget, setResolveTarget] = useState<FactConflictResponse | null>(null)

  const reload = useCallback(async () => {
    if (graphId === '') return
    setLoading(true)
    setLoadError(null)
    try {
      setCenter(await listGraphConflicts(graphId))
      setStateChanged(false)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t(`${K}.loadFailed`))
    } finally {
      setLoading(false)
    }
  }, [graphId, t])

  useEffect(() => {
    void reload()
  }, [reload])

  if (graphId === '') {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.missingId')}</div>
  }

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <Link to={graphPath(namespaceId, 'detail', graphId)}>
          {t('v3.namespace.pages.graph.common.backToList')}
        </Link>
        <h1 className="text-xl font-semibold">{t(`${K}.title`)}</h1>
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
      {stateChanged && (
        <Alert className="mb-4" type="warning" showIcon message={t(`${K}.stateChanged`)} />
      )}

      {loading ? (
        <Skeleton active className="p-6" />
      ) : center === null ? null : (
        <div className="flex flex-col gap-4">
          <div>
            <Typography.Text strong>{t(`${K}.factPairs`)}</Typography.Text>
            {center.fact_pairs.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(`${K}.empty`)} />
            ) : (
              <div className="mt-2 flex flex-col gap-3">
                {center.fact_pairs.map((pair) => (
                  <FactPairCard
                    key={`${pair.existing.public_id}-${pair.conflicting.public_id}`}
                    pair={pair}
                    onResolve={() => setResolveTarget(pair)}
                  />
                ))}
              </div>
            )}
          </div>

          <div>
            <Typography.Text strong>{t(`${K}.relationPairs`)}</Typography.Text>
            {center.relation_pairs.length === 0 ? (
              <p className="mt-1 text-small text-[var(--color-text-tertiary)]">
                {t(`${K}.noRelationPairs`)}
              </p>
            ) : (
              <ul className="mt-1 flex flex-col gap-1 text-small">
                {center.relation_pairs.map((pair) => (
                  <li
                    key={`${pair.a.public_id}-${pair.b.public_id}`}
                    className="rounded bg-[var(--color-bg-page)] p-2"
                  >
                    {pair.a.type}: {pair.a.subject} → {pair.a.object} ↔ {pair.b.subject} →{' '}
                    {pair.b.object}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <Typography.Text strong>{t(`${K}.evidence`)}</Typography.Text>
            {center.evidence.length === 0 ? (
              <p className="mt-1 text-small text-[var(--color-text-tertiary)]">
                {t(`${K}.noEvidence`)}
              </p>
            ) : (
              <ul className="mt-1 flex flex-col gap-2">
                {center.evidence.map((item) => (
                  <li key={item.public_id} className="rounded bg-[var(--color-bg-page)] p-2 text-small">
                    {item.content}
                    {item.page === null ? null : (
                      <span className="ml-2 text-[var(--color-text-tertiary)]">
                        {t('v3.namespace.pages.graph.common.pageNumber', { page: item.page })}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <Typography.Text strong>{t(`${K}.records`)}</Typography.Text>
            <Table
              className="mt-1"
              rowKey={(row) => `${row.target_public_id}-${row.version}-${row.created_at}`}
              size="small"
              dataSource={center.records}
              pagination={{ pageSize: 20, hideOnSinglePage: true }}
              columns={[
                { title: t(`${K}.recordTarget`), dataIndex: 'target_public_id' },
                { title: t('v3.namespace.pages.graph.common.versionLabel'), dataIndex: 'version' },
                {
                  title: t(`${K}.recordAction`),
                  dataIndex: 'action',
                  render: (value: string) =>
                    t(
                      `v3.namespace.pages.graph.knowledge.changeKind.${
                        value as FactRevisionResponse['change_kind']
                      }`,
                    ),
                },
                {
                  title: t(`${K}.recordActor`),
                  dataIndex: 'changed_by',
                  render: (value: string | null) => value ?? '-',
                },
                {
                  title: t(`${K}.recordReason`),
                  dataIndex: 'reason',
                  render: (value: string) => (value === '' ? '-' : value),
                },
                {
                  title: t(`${K}.recordTime`),
                  dataIndex: 'created_at',
                  render: (value: string) => new Date(value).toLocaleString(),
                },
              ]}
              locale={{ emptyText: <Empty description={t(`${K}.noRecords`)} /> }}
            />
          </div>
        </div>
      )}

      <ResolveModal
        graphId={graphId}
        pair={resolveTarget}
        onClose={() => setResolveTarget(null)}
        onResolved={async (applied) => {
          setResolveTarget(null)
          if (applied) message.success(t(`${K}.resolved`))
          else message.info(t(`${K}.replayed`))
          await reload()
        }}
        onStateChanged={async () => {
          setResolveTarget(null)
          // reload() clears the flag on success, so raise it afterwards.
          await reload()
          setStateChanged(true)
        }}
      />
    </div>
  )
}

function FactPairCard(props: { pair: FactConflictResponse; onResolve: () => void }) {
  const { t } = useTranslation('pages')
  const { pair } = props
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
      <div className="flex items-center justify-between gap-2">
        <Space wrap>
          <Typography.Text strong>{pair.predicate}</Typography.Text>
          <span className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.overlap`)}: {pair.overlap_from.slice(0, 10)} ~{' '}
            {pair.overlap_to === null ? t('v3.namespace.pages.graph.detail.present') : pair.overlap_to.slice(0, 10)}
          </span>
        </Space>
        <Button size="small" type="primary" onClick={props.onResolve}>
          {t(`${K}.resolve`)}
        </Button>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-3">
        {[pair.existing, pair.conflicting].map((fact, index) => (
          <div key={fact.public_id} className="rounded bg-[var(--color-bg-page)] p-2 text-small">
            <div className="flex items-center gap-2">
              <Tag>{index === 0 ? 'A' : 'B'}</Tag>
              <Typography.Text strong>{formatFactValue(fact.value)}</Typography.Text>
              <Tag color={fact.status === 'published' ? 'green' : 'gold'}>{statusLabel(fact.status)}</Tag>
            </div>
            <div className="mt-1 text-[var(--color-text-tertiary)]">
              {fact.valid_from.slice(0, 10)} ~{' '}
              {fact.valid_to === null ? t('v3.namespace.pages.graph.detail.present') : fact.valid_to.slice(0, 10)} ·{' '}
              {t('v3.namespace.pages.graph.common.version', { version: fact.version })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function ResolveModal(props: {
  graphId: string
  pair: FactConflictResponse | null
  onClose: () => void
  onResolved: (applied: boolean) => Promise<void>
  onStateChanged: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [action, setAction] = useState<ConflictActionDto>('keep_a')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (props.pair === null) return
    setAction('keep_a')
    setReason('')
  }, [props.pair])

  const submit = async () => {
    if (props.pair === null) return
    setSaving(true)
    try {
      const result = await resolveGraphConflict(props.graphId, {
        fact_a: props.pair.existing.public_id,
        fact_b: props.pair.conflicting.public_id,
        action,
        ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      })
      await props.onResolved(result.applied)
    } catch (error) {
      if (error instanceof HttpError && error.code === 'conflict_state') {
        await props.onStateChanged()
      } else {
        message.error(error instanceof Error ? error.message : t(`${K}.resolveFailed`))
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t(`${K}.resolveTitle`)}
      open={props.pair !== null}
      onCancel={props.onClose}
      okText={t(`${K}.resolve`)}
      confirmLoading={saving}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.action`)}
          <Select
            className="mt-1 w-full"
            value={action}
            onChange={setAction}
            options={ACTIONS.map((item) => ({ value: item, label: t(`${K}.actions.${item}`) }))}
          />
        </label>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.reason`)}
          <Input.TextArea
            className="mt-1"
            rows={2}
            maxLength={2000}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      </div>
    </Modal>
  )
}
