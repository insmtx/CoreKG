import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Alert, App, Button, Descriptions, Input, Modal, Popconfirm, Space, Table, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type {
  OntologyBindingHistoryEntryDto,
  OntologyGraphViewResponse,
  OntologyResolvedClassDto,
  OntologyResolvedRelationDto,
  OntologyRuleEntryDto,
  OntologyUpgradeBlocker,
  OntologyUpgradePreviewResponse,
  OntologyViewMemberDto,
} from '@corekg/contracts'
import {
  acceptGraphOntologyUpgrade,
  getGraphOntologyView,
  previewGraphOntologyUpgrade,
  rollbackGraphOntologyUpgrade,
} from '@/api/v3/domains/ontology'
import {
  deleteEdge,
  deleteTag,
  listEdges,
  listTags,
  type GraphEdge,
  type GraphTag,
} from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'
import { useNamespacePlugin } from '@/v3/namespace/plugins'
import { currentNamespaceId } from '@/v3/namespace/store'
import { PageState } from '../../components/PageState'
import { PluginDisabledPage } from '../../plugins/PluginRoute'
import { LocalEdgeModal, LocalTagModal } from './LocalOntologyModals'
import { graphPath } from './paths'

const K = 'v3.namespace.pages.graph.ontology'

/** Error details carry the internal impact report (camelCase counts). */
interface AcceptErrorImpact {
  blockers?: OntologyUpgradeBlocker[]
  affected?: { entityCount: number; relationCount: number; factCount: number; eventCount: number }
}

function BlockerList({ blockers }: { blockers: OntologyUpgradeBlocker[] }) {
  const { t } = useTranslation('pages')
  return (
    <ul className="mt-1 flex flex-col gap-1">
      {blockers.map((blocker) => (
        <li key={`${blocker.kind}:${blocker.key}`}>
          {t(`${K}.blockerKind.${blocker.kind}`)}: {blocker.key} ×{blocker.count}
          {blocker.sample.length > 0 ? ` (${blocker.sample.join(', ')})` : ''}
        </li>
      ))}
    </ul>
  )
}

/** Effective ontology view + local Tag/Edge CRUD + upgrade preview/accept/rollback. */
export function GraphOntologyPage() {
  const [params] = useSearchParams()
  const routeParams = useParams<{ id: string }>()
  const namespaceId = routeParams.id ?? currentNamespaceId() ?? ''
  const graphId = params.get('id') ?? ''
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const plugin = useNamespacePlugin(namespaceId, 'semantic.graph')
  const disabled = plugin !== undefined && !plugin.enabled
  const [view, setView] = useState<OntologyGraphViewResponse | null>(null)
  const [preview, setPreview] = useState<OntologyUpgradePreviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [accepting, setAccepting] = useState(false)
  const [acceptError, setAcceptError] = useState<{ text: string; impact: AcceptErrorImpact | null } | null>(null)
  const [rollbackTarget, setRollbackTarget] = useState<string | null>(null)
  const [rollbackReason, setRollbackReason] = useState('')
  const [rollingBack, setRollingBack] = useState(false)
  const [tags, setTags] = useState<GraphTag[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [tagModal, setTagModal] = useState<GraphTag | 'new' | null>(null)
  const [edgeModal, setEdgeModal] = useState<GraphEdge | 'new' | null>(null)

  const load = useCallback(async () => {
    if (disabled || graphId === '') {
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(null)
    try {
      const [viewResult, previewResult, tagList, edgeList] = await Promise.all([
        getGraphOntologyView(graphId),
        previewGraphOntologyUpgrade(graphId),
        listTags(graphId),
        listEdges(graphId),
      ])
      setView(viewResult)
      setPreview(previewResult)
      setTags(tagList.items)
      setEdges(edgeList.items)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t(`${K}.loadFailed`))
    } finally {
      setLoading(false)
    }
  }, [disabled, graphId, t])

  useEffect(() => {
    void load()
  }, [load])

  const accept = async () => {
    if (preview === null) return
    setAccepting(true)
    setAcceptError(null)
    try {
      await acceptGraphOntologyUpgrade(graphId, { candidate_hash: preview.candidate_hash })
      message.success(t(`${K}.accepted`))
      await load()
    } catch (error) {
      const impact =
        error instanceof HttpError
          ? ((error.details as { impact?: AcceptErrorImpact } | undefined)?.impact ?? null)
          : null
      setAcceptError({
        text: error instanceof HttpError && error.code === 'ontology_upgrade_blocked'
          ? t(`${K}.acceptBlocked`)
          : error instanceof Error ? error.message : t(`${K}.acceptFailed`),
        impact,
      })
    } finally {
      setAccepting(false)
    }
  }

  const confirmRollback = async () => {
    if (rollbackTarget === null) return
    setRollingBack(true)
    try {
      await rollbackGraphOntologyUpgrade(graphId, {
        target_eov_public_id: rollbackTarget,
        ...(rollbackReason === '' ? {} : { reason: rollbackReason }),
      })
      message.success(t(`${K}.rollbackDone`))
      setRollbackTarget(null)
      setRollbackReason('')
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.rollbackFailed`))
    } finally {
      setRollingBack(false)
    }
  }

  if (disabled) {
    return (
      <div className="v3-page v3-page--wide">
        <PluginDisabledPage namespaceId={namespaceId} pluginKey="semantic.graph" />
      </div>
    )
  }
  if (graphId === '') {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.missingId')}</div>
  }
  if (loading) return <PageState kind="loading" />
  if (loadError !== null) {
    return <PageState kind="error" message={loadError} retryLabel={t(`${K}.retry`)} onRetry={() => void load()} />
  }
  if (view === null || preview === null) {
    return <PageState kind="empty" title={t('v3.namespace.pages.graph.common.notFound')} />
  }

  const current = view.current
  const memberLabel = (member: OntologyViewMemberDto) =>
    `${t(`${K}.layer.${member.layer}`)} v${member.version} · ${member.ontology_public_id}`
  const sourceTag = (source: OntologyResolvedClassDto['source'], inherited: boolean) => (
    <Space size={4}>
      <Tag color={inherited ? 'default' : 'blue'}>{inherited ? t(`${K}.inherited`) : t(`${K}.local`)}</Tag>
      <Tag>{t(`${K}.layer.${source.layer}`)} v{source.version}</Tag>
    </Space>
  )
  const acceptDisabled = !preview.upgrade_available || preview.blocked || accepting
  // Local EOV items map back to graph-local tags/edges by name; inherited
  // items stay read-only (ruling 4).
  const localTag = (row: OntologyResolvedClassDto) =>
    row.inherited ? undefined : tags.find((tag) => tag.tag_name === row.name)
  const localEdge = (row: OntologyResolvedRelationDto) =>
    row.inherited ? undefined : edges.find((edge) => edge.name === row.name)
  const removeLocal = async (kind: 'tag' | 'edge', id: number) => {
    try {
      if (kind === 'tag') {
        await deleteTag(graphId, id)
      } else {
        await deleteEdge(graphId, id)
      }
      message.success(t('v3.namespace.pages.graph.common.deleted'))
      await load()
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t('v3.namespace.pages.graph.common.deleteFailed'),
      )
    }
  }

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <Link to={graphPath(namespaceId, 'detail', graphId)}>{t(`${K}.backToGraph`)}</Link>
        <h1 className="text-xl font-semibold">{t(`${K}.title`)}</h1>
        <Space className="v3-page-actions" wrap>
          <Link to={graphPath(namespaceId, 'edit', graphId)}>{t(`${K}.editLocalLink`)}</Link>
        </Space>
      </div>
      <p className="v3-page-subtitle">{t(`${K}.editLocalHint`)}</p>

      <Typography.Title level={5}>{t(`${K}.currentEov`)}</Typography.Title>
      <Descriptions
        size="small"
        column={2}
        bordered
        items={[
          { key: 'eov', label: t(`${K}.eovPublicId`), children: <code>{current.eov_public_id}</code> },
          { key: 'hash', label: t(`${K}.contentHash`), children: <code>{current.content_hash}</code> },
          { key: 'schema', label: t(`${K}.schemaVersion`), children: current.schema_version },
          { key: 'created', label: t(`${K}.createdAt`), children: current.created_at },
          {
            key: 'members',
            label: t(`${K}.members`),
            span: 2,
            children: (
              <Space wrap>
                {current.members.map((member) => (
                  <Tag key={member.ontology_public_id}>{memberLabel(member)}</Tag>
                ))}
              </Space>
            ),
          },
        ]}
      />

      <div className="mt-4 flex items-center">
        <Typography.Title level={5} className="!mb-0">{t(`${K}.classes`)}</Typography.Title>
        <Button size="small" className="ml-auto" onClick={() => setTagModal('new')}>
          {t('v3.namespace.pages.graph.edit.createTag')}
        </Button>
      </div>
      <Table<OntologyResolvedClassDto>
        rowKey="key"
        size="small"
        dataSource={current.classes}
        pagination={false}
        expandable={{
          expandedRowRender: (row) => (
            <ul className="flex flex-col gap-1 text-small">
              {row.properties.map((property) => (
                <li key={property.key}>
                  {property.key} ({property.name}): {property.type}
                  {property.required ? ` · ${t('v3.namespace.pages.graph.common.required')}` : ''}
                  {property.is_identifier ? ' · id' : ''}
                </li>
              ))}
            </ul>
          ),
          rowExpandable: (row) => row.properties.length > 0,
        }}
        columns={[
          { title: t(`${K}.key`), dataIndex: 'key' },
          { title: t(`${K}.name`), dataIndex: 'name' },
          { title: t(`${K}.parentKey`), dataIndex: 'parent_key', render: (value: string | null) => value ?? '-' },
          {
            title: t(`${K}.deprecated`),
            dataIndex: 'deprecated',
            render: (value: boolean) => (value ? <Tag color="orange">{t(`${K}.deprecated`)}</Tag> : '-'),
          },
          {
            title: t(`${K}.sourceLayer`),
            key: 'source',
            render: (_: unknown, row) => sourceTag(row.source, row.inherited),
          },
          {
            title: t('v3.namespace.pages.graph.common.actions'),
            key: 'actions',
            render: (_: unknown, row) => {
              const tag = localTag(row)
              if (tag === undefined) return null
              return (
                <Space>
                  <a onClick={() => setTagModal(tag)}>{t('v3.namespace.pages.graph.common.edit')}</a>
                  <Popconfirm
                    title={t('v3.namespace.pages.graph.edit.deleteTagConfirm')}
                    onConfirm={() => void removeLocal('tag', tag.tag_id)}
                  >
                    <a className="text-[var(--color-danger)]">
                      {t('v3.namespace.pages.graph.common.delete')}
                    </a>
                  </Popconfirm>
                </Space>
              )
            },
          },
        ]}
      />

      <div className="mt-4 flex items-center">
        <Typography.Title level={5} className="!mb-0">{t(`${K}.relations`)}</Typography.Title>
        <Button size="small" className="ml-auto" onClick={() => setEdgeModal('new')}>
          {t('v3.namespace.pages.graph.edit.createEdge')}
        </Button>
      </div>
      <Table<OntologyResolvedRelationDto>
        rowKey="key"
        size="small"
        dataSource={current.relations}
        pagination={false}
        columns={[
          { title: t(`${K}.key`), dataIndex: 'key' },
          { title: t(`${K}.name`), dataIndex: 'name' },
          { title: t(`${K}.subjectClassKey`), dataIndex: 'subject_class_key', render: (value: string | null) => value ?? '-' },
          { title: t(`${K}.objectClassKey`), dataIndex: 'object_class_key', render: (value: string | null) => value ?? '-' },
          { title: t(`${K}.matchWeight`), dataIndex: 'match_weight' },
          {
            title: t(`${K}.sourceLayer`),
            key: 'source',
            render: (_: unknown, row) => sourceTag(row.source, row.inherited),
          },
          {
            title: t('v3.namespace.pages.graph.common.actions'),
            key: 'actions',
            render: (_: unknown, row) => {
              const edge = localEdge(row)
              if (edge === undefined) return null
              return (
                <Space>
                  <a onClick={() => setEdgeModal(edge)}>{t('v3.namespace.pages.graph.common.edit')}</a>
                  <Popconfirm
                    title={t('v3.namespace.pages.graph.edit.deleteEdgeConfirm')}
                    onConfirm={() => void removeLocal('edge', edge.edge_id)}
                  >
                    <a className="text-[var(--color-danger)]">
                      {t('v3.namespace.pages.graph.common.delete')}
                    </a>
                  </Popconfirm>
                </Space>
              )
            },
          },
        ]}
      />

      <Typography.Title level={5} className="mt-4">{t(`${K}.rules`)}</Typography.Title>
      <Table<OntologyRuleEntryDto>
        rowKey="id"
        size="small"
        dataSource={current.rules}
        pagination={false}
        columns={[
          { title: 'ID', dataIndex: 'id' },
          {
            title: t(`${K}.severityLabel`),
            dataIndex: 'severity',
            render: (value: OntologyRuleEntryDto['severity']) => (
              <Tag color={value === 'error' ? 'red' : 'orange'}>
                {t(`v3.admin.pages.ontologyDetail.severity.${value}`)}
              </Tag>
            ),
          },
          { title: t(`${K}.ruleKind`), key: 'kind', render: (_: unknown, row) => <code>{row.rule.kind}</code> },
          {
            title: t(`${K}.sourceLayer`),
            key: 'source',
            render: (_: unknown, row) => sourceTag(row.source, row.inherited),
          },
        ]}
      />

      <Typography.Title level={5} className="mt-4">{t(`${K}.upgrade`)}</Typography.Title>
      {!preview.upgrade_available ? (
        <Alert type="info" showIcon message={t(`${K}.noUpgrade`)} />
      ) : (
        <div className="flex flex-col gap-2">
          <Alert type={preview.blocked ? 'warning' : 'info'} showIcon message={t(`${K}.upgradeAvailable`)} />
          <Descriptions
            size="small"
            column={2}
            bordered
            items={[
              { key: 'candidate', label: t(`${K}.candidateHash`), children: <code>{preview.candidate_hash}</code> },
              {
                key: 'members',
                label: t(`${K}.members`),
                children: (
                  <Space wrap>
                    {preview.members.map((member) => (
                      <Tag key={member.ontology_public_id}>
                        {t(`${K}.layer.${member.layer}`)} v{member.version} · {member.ontology_public_id}
                      </Tag>
                    ))}
                  </Space>
                ),
              },
              {
                key: 'affected',
                label: t(`${K}.affected`),
                span: 2,
                children: (
                  <span>
                    {t(`${K}.entityCount`)}: {preview.affected.entity_count} ·{' '}
                    {t(`${K}.relationCount`)}: {preview.affected.relation_count} ·{' '}
                    {t(`${K}.factCount`)}: {preview.affected.fact_count} ·{' '}
                    {t(`${K}.eventCount`)}: {preview.affected.event_count}
                    {preview.affected.samples.entities.length > 0
                      ? ` (${preview.affected.samples.entities.join(', ')})`
                      : ''}
                  </span>
                ),
              },
            ]}
          />
          {preview.blocked && (
            <Alert
              type="error"
              showIcon
              message={t(`${K}.blockedReason`)}
              description={
                <div>
                  <Typography.Text strong>{t(`${K}.blockers`)}:</Typography.Text>
                  <BlockerList blockers={preview.blockers} />
                </div>
              }
            />
          )}
        </div>
      )}
      <Space className="mt-2">
        <Button
          type="primary"
          loading={accepting}
          disabled={acceptDisabled}
          onClick={() => void accept()}
        >
          {t(`${K}.accept`)}
        </Button>
      </Space>

      {acceptError !== null && (
        <Alert
          className="mt-2"
          type="error"
          showIcon
          closable
          onClose={() => setAcceptError(null)}
          message={acceptError.text}
          description={
            acceptError.impact === null ? undefined : (
              <div className="flex flex-col gap-1">
                {acceptError.impact.blockers && acceptError.impact.blockers.length > 0 && (
                  <div>
                    <Typography.Text strong>{t(`${K}.blockers`)}:</Typography.Text>
                    <BlockerList blockers={acceptError.impact.blockers} />
                  </div>
                )}
                {acceptError.impact.affected && (
                  <Typography.Text type="secondary">
                    {t(`${K}.entityCount`)}: {acceptError.impact.affected.entityCount} ·{' '}
                    {t(`${K}.relationCount`)}: {acceptError.impact.affected.relationCount} ·{' '}
                    {t(`${K}.factCount`)}: {acceptError.impact.affected.factCount} ·{' '}
                    {t(`${K}.eventCount`)}: {acceptError.impact.affected.eventCount}
                  </Typography.Text>
                )}
              </div>
            )
          }
        />
      )}

      <Typography.Title level={5} className="mt-4">{t(`${K}.history`)}</Typography.Title>
      <Table<OntologyBindingHistoryEntryDto>
        rowKey={(row) => `${row.to_eov_public_id}-${row.created_at}`}
        size="small"
        dataSource={view.history}
        pagination={false}
        locale={{ emptyText: t(`${K}.emptyHistory`) }}
        columns={[
          {
            title: t(`${K}.changeKindLabel`),
            dataIndex: 'change_kind',
            render: (value: OntologyBindingHistoryEntryDto['change_kind']) => (
              <Tag>{t(`${K}.changeKind.${value}`)}</Tag>
            ),
          },
          {
            title: t(`${K}.fromEov`),
            dataIndex: 'from_eov_public_id',
            render: (value: string | null) => (value === null ? '-' : <code>{value}</code>),
          },
          {
            title: t(`${K}.toEov`),
            dataIndex: 'to_eov_public_id',
            render: (value: string) => <code>{value}</code>,
          },
          { title: t(`${K}.reason`), dataIndex: 'reason', render: (value: string | null) => value ?? '-' },
          { title: t(`${K}.time`), dataIndex: 'created_at' },
          {
            title: t('v3.namespace.pages.graph.common.actions'),
            key: 'actions',
            render: (_: unknown, row) =>
              row.from_eov_public_id !== null && row.from_eov_public_id !== current.eov_public_id ? (
                <Button
                  size="small"
                  onClick={() => {
                    setRollbackReason('')
                    setRollbackTarget(row.from_eov_public_id)
                  }}
                >
                  {t(`${K}.rollback`)}
                </Button>
              ) : null,
          },
        ]}
      />

      <Modal
        title={t(`${K}.rollbackTitle`)}
        open={rollbackTarget !== null}
        onCancel={() => setRollbackTarget(null)}
        onOk={() => void confirmRollback()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        okButtonProps={{ danger: true, disabled: rollingBack }}
        confirmLoading={rollingBack}
      >
        <p>{t(`${K}.rollbackConfirm`, { id: rollbackTarget ?? '' })}</p>
        <div className="flex flex-col gap-1">
          <Typography.Text>{t(`${K}.rollbackReasonLabel`)}</Typography.Text>
          <Input
            maxLength={2000}
            value={rollbackReason}
            onChange={(event) => setRollbackReason(event.target.value)}
            aria-label={t(`${K}.rollbackReasonLabel`)}
          />
        </div>
      </Modal>

      <LocalTagModal
        graphId={graphId}
        value={tagModal}
        onClose={() => setTagModal(null)}
        onSaved={load}
      />
      <LocalEdgeModal
        graphId={graphId}
        tags={tags}
        value={edgeModal}
        onClose={() => setEdgeModal(null)}
        onSaved={load}
      />
    </div>
  )
}