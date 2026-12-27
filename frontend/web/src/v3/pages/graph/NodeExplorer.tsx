import { useCallback, useEffect, useRef, useState } from 'react'
import {
  App,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import { useTranslation } from 'react-i18next'
import type { SourceCandidateDto } from '@corekg/contracts'
import {
  createNode,
  createRelation,
  getNode,
  listEdges,
  listNodes,
  listSourceCandidates,
  listTags,
  neighbors,
  type GraphEdge,
  type GraphNode,
  type GraphNodeDetail,
  type GraphSubgraph,
  type GraphTag,
} from '@/api/v3/domains/graph'
import { statusLabel } from '../../status'
import { GraphCanvas } from './GraphCanvas'
import { formatFactValue } from './NodeKnowledge'

export function NodeExplorer(props: { graphId: string; readOnly?: boolean }) {
  const { graphId } = props
  const readOnly = props.readOnly === true
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [tags, setTags] = useState<GraphTag[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [tagId, setTagId] = useState<number | undefined>()
  const [visibilityFilter, setVisibilityFilter] = useState<string | undefined>()
  const [asOf, setAsOf] = useState('')
  const [detail, setDetail] = useState<GraphNodeDetail | null>(null)
  const [candidates, setCandidates] = useState<SourceCandidateDto[] | null>(null)
  const [candidatesFailed, setCandidatesFailed] = useState(false)
  const [subgraph, setSubgraph] = useState<GraphSubgraph | null>(null)
  const [nodeModal, setNodeModal] = useState(false)
  const [relationModal, setRelationModal] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [nodePage, tagPage, edgePage] = await Promise.all([
        listNodes(graphId, {
          q: q || undefined,
          tagId,
          asOf: asOf === '' ? undefined : new Date(`${asOf}T23:59:59.999Z`).toISOString(),
          limit: 200,
        }),
        listTags(graphId),
        listEdges(graphId),
      ])
      setNodes(nodePage.items)
      setTags(tagPage.items)
      setEdges(edgePage.items)
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t('v3.namespace.pages.graph.common.loadGraphFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, message, q, t, tagId, asOf])

  useEffect(() => {
    void load()
  }, [load])

  const openRequestId = useRef(0)
  const openNode = useCallback(
    async (node: GraphNode) => {
      // Guard against stale responses when opening A then B quickly (M3).
      const requestId = ++openRequestId.current
      setSubgraph(null)
      setCandidates(null)
      setCandidatesFailed(false)
      // Source candidates degrade independently of the node detail (ruling 10).
      listSourceCandidates(graphId, {
        target_type: 'entity',
        target_public_id: node.public_id,
      })
        .then((page) => {
          if (requestId === openRequestId.current) setCandidates(page.items)
        })
        .catch(() => {
          if (requestId === openRequestId.current) setCandidatesFailed(true)
        })
      try {
        const loaded = await getNode(graphId, node.public_id)
        if (requestId === openRequestId.current) setDetail(loaded)
      } catch (error) {
        if (requestId !== openRequestId.current) return
        message.error(
          error instanceof Error
            ? error.message
            : t('v3.namespace.pages.graph.common.loadNodeDetailFailed'),
        )
      }
    },
    [graphId, message, t],
  )

  const expand = async () => {
    if (!detail) return
    try {
      setSubgraph(
        await neighbors(graphId, detail.public_id, { depth: 1, direction: 'both', limit: 100 }),
      )
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.expandNeighborsFailed'),
      )
    }
  }

  const nameOf = (publicId: string) =>
    nodes.find((node) => node.public_id === publicId)?.name ?? publicId

  return (
    <div className="flex flex-col gap-3">
      <Space wrap>
        <Input.Search
          placeholder={t('v3.namespace.pages.graph.nodeExplorer.searchPlaceholder')}
          allowClear
          style={{ width: 240 }}
          onSearch={setQ}
        />
        <Select
          allowClear
          placeholder={t('v3.namespace.pages.graph.nodeExplorer.filterByType')}
          style={{ width: 180 }}
          value={tagId}
          onChange={setTagId}
          options={tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
        />
        <Select
          allowClear
          placeholder={t('v3.namespace.pages.graph.nodeExplorer.filterByVisibility')}
          style={{ width: 150 }}
          value={visibilityFilter}
          onChange={setVisibilityFilter}
          options={[
            { value: 'space', label: t('v3.namespace.pages.graph.common.visibilitySpace') },
            {
              value: 'restricted',
              label: t('v3.namespace.pages.graph.common.visibilityRestricted'),
            },
          ]}
        />
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t('v3.namespace.pages.graph.nodeExplorer.asOfLabel')}
          <Input
            type="date"
            style={{ width: 160 }}
            value={asOf}
            onChange={(event) => setAsOf(event.target.value)}
          />
        </label>
        {!readOnly && (
          <>
            <Button onClick={() => setNodeModal(true)}>
              {t('v3.namespace.pages.graph.common.createNode')}
            </Button>
            <Button onClick={() => setRelationModal(true)} disabled={nodes.length < 2}>
              {t('v3.namespace.pages.graph.common.createRelation')}
            </Button>
          </>
        )}
        <Button onClick={() => void load()}>
          {t('v3.namespace.pages.graph.common.refresh')}
        </Button>
      </Space>

      <Table
        rowKey="public_id"
        loading={loading}
        dataSource={nodes.filter(
          (node) => visibilityFilter === undefined || node.visibility === visibilityFilter,
        )}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        onRow={(row) => ({ onClick: () => void openNode(row) })}
        columns={[
          { title: t('v3.namespace.pages.graph.common.name'), dataIndex: 'name' },
          { title: t('v3.namespace.pages.graph.common.type'), dataIndex: 'class' },
          {
            title: t('v3.namespace.pages.graph.common.status'),
            dataIndex: 'status',
            render: (value: string) => (
              <Tag color={value === 'published' ? 'green' : 'gold'}>{statusLabel(value)}</Tag>
            ),
          },
          {
            title: t('v3.namespace.pages.graph.common.visibility'),
            dataIndex: 'visibility',
            render: (value: string) => (
              <Tag color={value === 'restricted' ? 'gold' : 'default'}>
                {value === 'restricted'
                  ? t('v3.namespace.pages.graph.common.visibilityRestricted')
                  : t('v3.namespace.pages.graph.common.visibilitySpace')}
              </Tag>
            ),
          },
          {
            title: t('v3.namespace.pages.graph.common.properties'),
            render: (_, row) => {
              const entries = Object.entries(row.properties ?? {})
              return entries.length === 0
                ? '-'
                : entries.map(([key, value]) => (
                    <Tag key={key}>
                      {key}:{String(value)}
                    </Tag>
                  ))
            },
          },
        ]}
        locale={{
          emptyText: <Empty description={t('v3.namespace.pages.graph.nodeExplorer.empty')} />,
        }}
      />

      <Drawer
        width={620}
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={
          detail === null
            ? ''
            : t('v3.namespace.pages.graph.common.nodeOption', {
                name: detail.name,
                class: detail.class,
              })
        }
        extra={
          <Button onClick={() => void expand()} disabled={detail === null}>
            {t('v3.namespace.pages.graph.nodeExplorer.expandNeighbors')}
          </Button>
        }
      >
        {detail !== null && (
          <div className="flex flex-col gap-4">
            <Space>
              <Tag color={detail.status === 'published' ? 'green' : 'gold'}>{statusLabel(detail.status)}</Tag>
              <span className="text-small text-[var(--color-text-tertiary)]">
                {t('v3.namespace.pages.graph.nodeExplorer.version', { version: detail.version })}
              </span>
            </Space>
            <div>
              <Typography.Text strong>{t('v3.namespace.pages.graph.common.properties')}</Typography.Text>
              <pre className="mt-1 rounded bg-[var(--color-bg-page)] p-2 text-small">
                {JSON.stringify(detail.properties, null, 2)}
              </pre>
            </div>
            <div>
              <Typography.Text strong>{t('v3.namespace.pages.graph.nodeExplorer.outgoing')}</Typography.Text>
              {detail.outgoing.length === 0 ? (
                <p className="text-body text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.none')}
                </p>
              ) : (
                <ul className="mt-1">
                  {detail.outgoing.map((relation) => (
                    <li key={relation.public_id} className="text-body">
                      {relation.type} → {nameOf(relation.object)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Typography.Text strong>{t('v3.namespace.pages.graph.nodeExplorer.incoming')}</Typography.Text>
              {detail.incoming.length === 0 ? (
                <p className="text-body text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.none')}
                </p>
              ) : (
                <ul className="mt-1">
                  {detail.incoming.map((relation) => (
                    <li key={relation.public_id} className="text-body">
                      {nameOf(relation.subject)} → {relation.type}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Typography.Text strong>{t('v3.namespace.pages.graph.inspector.evidence')}</Typography.Text>
              {detail.evidence.length === 0 ? (
                <p className="text-body text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.none')}
                </p>
              ) : (
                <ul className="mt-1 flex flex-col gap-2">
                  {detail.evidence.map((item) => (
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
              <Typography.Text strong>{t('v3.namespace.pages.graph.nodeExplorer.aliases')}</Typography.Text>
              {detail.aliases.length === 0 ? (
                <p className="text-body text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.none')}
                </p>
              ) : (
                <ul className="mt-1">
                  {detail.aliases.map((alias) => (
                    <li key={alias.public_id} className="text-body">
                      {alias.alias} <Tag>{alias.source}</Tag>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Typography.Text strong>{t('v3.namespace.pages.graph.nodeExplorer.facts')}</Typography.Text>
              {detail.facts.length === 0 ? (
                <p className="text-body text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.none')}
                </p>
              ) : (
                <ul className="mt-1">
                  {detail.facts.map((fact) => (
                    <li key={fact.public_id} className="text-body">
                      {fact.predicate}: {formatFactValue(fact.value)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Typography.Text strong>{t('v3.namespace.pages.graph.nodeExplorer.events')}</Typography.Text>
              {detail.events.length === 0 ? (
                <p className="text-body text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.none')}
                </p>
              ) : (
                <ul className="mt-1">
                  {detail.events.map((event) => (
                    <li key={event.public_id} className="text-body">
                      {event.event_type} · {new Date(event.occurred_at).toLocaleString()}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Typography.Text strong>
                {t('v3.namespace.pages.graph.nodeExplorer.sourceCandidates')}
              </Typography.Text>
              {candidatesFailed ? (
                <p className="text-body text-[var(--color-warning)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.sourceCandidatesFailed')}
                </p>
              ) : candidates === null ? (
                <p className="text-body text-[var(--color-text-tertiary)]">…</p>
              ) : candidates.length === 0 ? (
                <p className="text-body text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.nodeExplorer.noSourceCandidates')}
                </p>
              ) : (
                <ul className="mt-1">
                  {candidates.map((candidate) => (
                    <li key={candidate.candidate_public_id} className="text-body">
                      <Tag>{candidate.link_kind}</Tag>
                      {candidate.candidate_public_id}
                      <span className="ml-2 text-small text-[var(--color-text-tertiary)]">
                        {candidate.run_public_id}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {subgraph !== null && (
              <div>
                <Typography.Text strong>{t('v3.namespace.pages.graph.nodeExplorer.neighborView')}</Typography.Text>
                <GraphCanvas
                  nodes={subgraph.nodes}
                  edges={subgraph.edges}
                  selectedId={detail.public_id}
                />
              </div>
            )}
          </div>
        )}
      </Drawer>

      {!readOnly && (
        <>
          <NodeModal
            graphId={graphId}
            tags={tags}
            open={nodeModal}
            onClose={() => setNodeModal(false)}
            onSaved={load}
          />
          <RelationModal
            graphId={graphId}
            nodes={nodes}
            edges={edges}
            open={relationModal}
            onClose={() => setRelationModal(false)}
            onSaved={load}
          />
        </>
      )}
    </div>
  )
}

function NodeModal(props: {
  graphId: string
  tags: GraphTag[]
  open: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [form] = Form.useForm<{ tag_id: number; name: string; properties?: string }>()

  return (
    <Modal
      title={t('v3.namespace.pages.graph.nodeExplorer.nodeModalTitle')}
      open={props.open}
      onCancel={props.onClose}
      destroyOnHidden
      onOk={async () => {
        const values = await form.validateFields()
        try {
          await createNode(props.graphId, {
            tag_id: values.tag_id,
            name: values.name,
            properties: parseProperties(values.properties),
          })
          message.success(t('v3.namespace.pages.graph.common.nodeCreated'))
          form.resetFields()
          props.onClose()
          await props.onSaved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.createFailed'),
          )
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item
          name="tag_id"
          label={t('v3.namespace.pages.graph.common.type')}
          rules={[
            {
              required: true,
              message: t('v3.namespace.pages.graph.nodeExplorer.selectTypeRequired'),
            },
          ]}
        >
          <Select
            options={props.tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
          />
        </Form.Item>
        <Form.Item
          name="name"
          label={t('v3.namespace.pages.graph.common.name')}
          rules={[
            { required: true, message: t('v3.namespace.pages.graph.nodeExplorer.nameRequired') },
          ]}
        >
          <Input maxLength={200} />
        </Form.Item>
        <Form.Item
          name="properties"
          label={t('v3.namespace.pages.graph.nodeExplorer.propertiesOptional')}
          rules={[
            {
              validator: jsonValidator(
                t('v3.namespace.pages.graph.common.jsonObjectRequired'),
                t('v3.namespace.pages.graph.common.jsonInvalid'),
              ),
            },
          ]}
        >
          <Input.TextArea
            rows={4}
            placeholder={t('v3.namespace.pages.graph.nodeExplorer.propertiesPlaceholder')}
          />
        </Form.Item>
      </Form>
    </Modal>
  )
}

function RelationModal(props: {
  graphId: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  open: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [form] = Form.useForm<{
    type_id: number
    subject: string
    object: string
    properties?: string
  }>()

  const nodeOptions = props.nodes.map((node) => ({
    value: node.public_id,
    label: t('v3.namespace.pages.graph.common.nodeOption', {
      name: node.name,
      class: node.class,
    }),
  }))

  return (
    <Modal
      title={t('v3.namespace.pages.graph.nodeExplorer.relationModalTitle')}
      open={props.open}
      onCancel={props.onClose}
      destroyOnHidden
      onOk={async () => {
        const values = await form.validateFields()
        try {
          await createRelation(props.graphId, {
            type_id: values.type_id,
            subject: values.subject,
            object: values.object,
            properties: parseProperties(values.properties),
          })
          message.success(t('v3.namespace.pages.graph.common.relationCreated'))
          form.resetFields()
          props.onClose()
          await props.onSaved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.createFailed'),
          )
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item
          name="type_id"
          label={t('v3.namespace.pages.graph.common.relationType')}
          rules={[
            {
              required: true,
              message: t('v3.namespace.pages.graph.nodeExplorer.relationTypeRequired'),
            },
          ]}
        >
          <Select options={props.edges.map((edge) => ({ value: edge.edge_id, label: edge.name }))} />
        </Form.Item>
        <Form.Item
          name="subject"
          label={t('v3.namespace.pages.graph.common.source')}
          rules={[
            { required: true, message: t('v3.namespace.pages.graph.nodeExplorer.sourceRequired') },
          ]}
        >
          <Select showSearch optionFilterProp="label" options={nodeOptions} />
        </Form.Item>
        <Form.Item
          name="object"
          label={t('v3.namespace.pages.graph.common.target')}
          rules={[
            { required: true, message: t('v3.namespace.pages.graph.nodeExplorer.targetRequired') },
          ]}
        >
          <Select showSearch optionFilterProp="label" options={nodeOptions} />
        </Form.Item>
        <Form.Item
          name="properties"
          label={t('v3.namespace.pages.graph.nodeExplorer.propertiesOptional')}
          rules={[
            {
              validator: jsonValidator(
                t('v3.namespace.pages.graph.common.jsonObjectRequired'),
                t('v3.namespace.pages.graph.common.jsonInvalid'),
              ),
            },
          ]}
        >
          <Input.TextArea rows={3} />
        </Form.Item>
      </Form>
    </Modal>
  )
}

function parseProperties(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined || raw.trim() === '') return {}
  return JSON.parse(raw) as Record<string, unknown>
}

function jsonValidator(objectMessage: string, invalidMessage: string) {
  return (_: unknown, value: string | undefined) => {
    if (value === undefined || value.trim() === '') return Promise.resolve()
    try {
      const parsed: unknown = JSON.parse(value)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return Promise.reject(new Error(objectMessage))
      }
      return Promise.resolve()
    } catch {
      return Promise.reject(new Error(invalidMessage))
    }
  }
}
