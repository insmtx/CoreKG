import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  App,
  Button,
  Card,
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
} from 'antd'
import { useTranslation } from 'react-i18next'
import type { EventResponse, FactResponse } from '@corekg/contracts'
import {
  createNode,
  createRelation,
  getGraph,
  importTemplate,
  listEdges,
  listEvents,
  listFacts,
  listNodes,
  listRelations,
  listTags,
  neighbors,
  type GraphEdge,
  type GraphNode,
  type GraphRelation,
  type GraphSummary,
  type GraphTag,
} from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { useNamespacePlugin } from '@/v3/namespace/plugins'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { statusLabel } from '../../status'
import { graphPath } from './paths'
import { GraphCanvas } from './GraphCanvas'
import { GraphInspector } from './GraphInspector'
import { formatFactValue } from './NodeKnowledge'
import { NodeExplorer } from './NodeExplorer'
import { GraphImportSmartModal } from './GraphImportSmartModal'
import { QuickImportModal } from './QuickImportModal'
import { ReviewPanel } from './ReviewPanel'
import { V3_GRAPH_TEMPLATES, type GraphTemplate } from './templates'

export function GraphDetailPage() {
  const [params] = useSearchParams()
  const routeParams = useParams<{ id: string }>()
  const graphId = params.get('id') ?? ''
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [graph, setGraph] = useState<GraphSummary | null>(null)
  const namespaceId =
    routeParams.id ?? currentNamespaceId() ?? graph?.namespace_id ?? ''
  const plugin = useNamespacePlugin(namespaceId, 'semantic.graph')
  const disabled = plugin !== undefined && !plugin.enabled
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [relations, setRelations] = useState<GraphRelation[]>([])
  const [tags, setTags] = useState<GraphTag[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<'canvas' | 'table'>('canvas')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedRelationId, setSelectedRelationId] = useState<string | null>(null)
  const [extraRelation, setExtraRelation] = useState<GraphRelation | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [smartImportOpen, setSmartImportOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [connectPair, setConnectPair] = useState<{ from: GraphNode; to: GraphNode } | null>(null)
  const [connectTypeId, setConnectTypeId] = useState<number | undefined>()
  const [highlightedIds, setHighlightedIds] = useState<string[]>([])
  const [templateBusy, setTemplateBusy] = useState(false)
  const highlightTimer = useRef<number | null>(null)

  const load = useCallback(
    async (initial: boolean) => {
      if (!graphId) return
      if (initial) setLoading(true)
      try {
        const [info, nodePage, relationPage, tagPage, edgePage] = await Promise.all([
          getGraph(graphId),
          listNodes(graphId, { limit: 200 }),
          listRelations(graphId, { limit: 200 }),
          listTags(graphId),
          listEdges(graphId),
        ])
        setGraph(info)
        setNodes(nodePage.items)
        setRelations(relationPage.items)
        setTags(tagPage.items)
        setEdges(edgePage.items)
      } catch (error) {
        message.error(
          error instanceof Error
            ? error.message
            : t('v3.namespace.pages.graph.common.loadGraphFailed'),
        )
      } finally {
        if (initial) setLoading(false)
      }
    },
    [graphId, message, t],
  )

  useEffect(() => {
    void load(true)
  }, [load])

  useEffect(
    () => () => {
      if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current)
    },
    [],
  )

  const refresh = useCallback(async () => {
    await load(false)
  }, [load])

  const highlight = useCallback((ids: string[]) => {
    if (ids.length === 0) return
    setHighlightedIds(ids)
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current)
    highlightTimer.current = window.setTimeout(() => setHighlightedIds([]), 2000)
  }, [])

  // Post-merge jump: the resolution center links here with ?node=<canonical>.
  const focusNodeId = params.get('node')
  useEffect(() => {
    if (focusNodeId === null || loading) return
    setSelectedNodeId(focusNodeId)
    highlight([focusNodeId])
  }, [focusNodeId, loading, highlight])

  const selectedNode = nodes.find((node) => node.public_id === selectedNodeId) ?? null
  const selectedRelation =
    selectedRelationId === null
      ? null
      : (relations.find((relation) => relation.public_id === selectedRelationId) ??
        (extraRelation?.public_id === selectedRelationId ? extraRelation : null))

  const expandNode = async (node: GraphNode) => {
    try {
      const subgraph = await neighbors(graphId, node.public_id, {
        depth: 1,
        direction: 'both',
        limit: 100,
      })
      setNodes((current) => mergeByPublicId(current, subgraph.nodes))
      setRelations((current) => mergeByPublicId(current, subgraph.edges))
      highlight([node.public_id])
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.expandNeighborsFailed'),
      )
    }
  }

  const applyTemplate = async (template: GraphTemplate) => {
    setTemplateBusy(true)
    try {
      await importTemplate(graphId, { tags: template.tags, edges: template.edges })
      message.success(
        t('v3.namespace.pages.graph.detail.applyTemplateSuccess', {
          name: t(`v3.namespace.pages.graph.templates.${template.id}.name`),
        }),
      )
      await refresh()
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.detail.applyTemplateFailed'),
      )
    } finally {
      setTemplateBusy(false)
    }
  }

  const createConnectedRelation = async () => {
    if (connectPair === null || connectTypeId === undefined) return
    try {
      await createRelation(graphId, {
        type_id: connectTypeId,
        subject: connectPair.from.public_id,
        object: connectPair.to.public_id,
      })
      message.success(t('v3.namespace.pages.graph.common.relationCreated'))
      const ids = [connectPair.from.public_id, connectPair.to.public_id]
      setConnectPair(null)
      setConnectTypeId(undefined)
      await refresh()
      highlight(ids)
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.createRelationFailed'),
      )
    }
  }

  const compatibleEdges =
    connectPair === null
      ? []
      : edges.filter(
          (edge) =>
            (edge.source_tag_id === null || edge.source_tag_id === connectPair.from.tag_id) &&
            (edge.target_tag_id === null || edge.target_tag_id === connectPair.to.tag_id),
        )

  if (!graphId) {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.missingId')}</div>
  }
  if (loading) return <Skeleton active className="p-6" />
  if (!graph) {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.notFound')}</div>
  }

  return (
    <div className="v3-page v3-page--wide v3-page--canvas">
      <div className="v3-page-header">
        <Link to={graphPath(namespaceId, 'list')}>
          {t('v3.namespace.pages.graph.common.backToList')}
        </Link>
        <h1 className="text-xl font-semibold">{graph.name}</h1>
        <Tag color={graph.status === 'active' ? 'green' : 'default'}>{statusLabel(graph.status)}</Tag>
        <span className="text-small text-[var(--color-text-tertiary)]">
          {t('v3.namespace.pages.graph.detail.ontologyVersion', {
            version: graph.ontology.version,
          })}
        </span>
        <Space className="v3-page-actions" wrap>
          {!disabled && (
            <>
              <Button type="primary" onClick={() => setImportOpen(true)}>
                {t('v3.namespace.pages.graph.detail.quickAdd')}
              </Button>
              <Button onClick={() => setSmartImportOpen(true)}>
                {t('v3.namespace.pages.graph.detail.smartImport')}
              </Button>
              <Button onClick={() => setReviewOpen(true)}>
                {t('v3.namespace.pages.graph.detail.documentExtract')}
              </Button>
            </>
          )}
          <Button onClick={() => setView(view === 'canvas' ? 'table' : 'canvas')}>
            {view === 'canvas'
              ? t('v3.namespace.pages.graph.detail.tableView')
              : t('v3.namespace.pages.graph.detail.backToCanvas')}
          </Button>
          {!disabled && (
            <>
              <Link to={graphPath(namespaceId, 'resolutions', graphId)}>
                {t('v3.namespace.pages.graph.detail.resolutionCenter')}
              </Link>
              <Link to={graphPath(namespaceId, 'conflicts', graphId)}>
                {t('v3.namespace.pages.graph.detail.conflictCenter')}
              </Link>
              <Link to={graphPath(namespaceId, 'ontology', graphId)}>
                {t('v3.namespace.pages.graph.detail.ontologyView')}
              </Link>
              <Link to={graphPath(namespaceId, 'edit', graphId)}>
                {t('v3.namespace.pages.graph.detail.editOntology')}
              </Link>
            </>
          )}
        </Space>
      </div>
      {disabled && <DisabledPluginNotice namespaceId={namespaceId} pluginKey="semantic.graph" />}
      {graph.description ? (
        <p className="v3-page-subtitle">{graph.description}</p>
      ) : null}

      {view === 'table' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Tabs
            items={[
              {
                key: 'nodes',
                label: t('v3.namespace.pages.graph.detail.nodesTab'),
                children: <NodeExplorer graphId={graphId} readOnly={disabled} />,
              },
              {
                key: 'relations',
                label: t('v3.namespace.pages.graph.detail.relationsTab'),
                children: <RelationTable graphId={graphId} edges={edges} />,
              },
              {
                key: 'facts',
                label: t('v3.namespace.pages.graph.detail.factsTab'),
                children: <FactTable graphId={graphId} namespaceId={graph.namespace_id} />,
              },
              {
                key: 'events',
                label: t('v3.namespace.pages.graph.detail.eventsTab'),
                children: <EventTable graphId={graphId} namespaceId={graph.namespace_id} />,
              },
            ]}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4">
          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
            <GraphCanvas
              nodes={nodes}
              edges={relations}
              selectedId={selectedNodeId ?? undefined}
              selectedEdgeId={selectedRelationId ?? undefined}
              highlightedIds={highlightedIds}
              onSelect={(node) => {
                setSelectedNodeId(node.public_id)
                setSelectedRelationId(null)
              }}
              onSelectEdge={(relation) => {
                setSelectedNodeId(null)
                setSelectedRelationId(relation.public_id)
                setExtraRelation(relation)
              }}
              onCreateNodeAt={disabled ? undefined : () => setCreateOpen(true)}
              onExpandNode={(node) => void expandNode(node)}
              onConnect={
                disabled
                  ? undefined
                  : (from, to) => {
                      setConnectPair({ from, to })
                      setConnectTypeId(undefined)
                    }
              }
            />
            {nodes.length === 0 && (
              <div className="absolute inset-0 flex items-center justify-center bg-[var(--color-bg-surface)]/85 p-6">
                <div className="flex max-w-lg flex-col items-center gap-3 text-center">
                  <Empty description={t('v3.namespace.pages.graph.detail.emptyCanvas')} />
                  {!disabled && (
                    <>
                      <div className="text-small text-[var(--color-text-tertiary)]">
                        {t('v3.namespace.pages.graph.detail.startFromTemplate')}
                      </div>
                      <Space wrap>
                        {V3_GRAPH_TEMPLATES.map((template) => (
                          <Button
                            key={template.id}
                            loading={templateBusy}
                            onClick={() => void applyTemplate(template)}
                          >
                            {t(`v3.namespace.pages.graph.templates.${template.id}.name`)}
                          </Button>
                        ))}
                      </Space>
                      <Space wrap>
                        <Button type="primary" onClick={() => setImportOpen(true)}>
                          {t('v3.namespace.pages.graph.detail.bulkImport')}
                        </Button>
                        <Button onClick={() => setSmartImportOpen(true)}>
                          {t('v3.namespace.pages.graph.detail.smartImport')}
                        </Button>
                        <Button onClick={() => setReviewOpen(true)}>
                          {t('v3.namespace.pages.graph.detail.uploadExtract')}
                        </Button>
                        <Button onClick={() => setCreateOpen(true)}>
                          {t('v3.namespace.pages.graph.detail.createNodeManual')}
                        </Button>
                      </Space>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
          <div className="w-[380px] shrink-0 overflow-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
            <GraphInspector
              graphId={graphId}
              namespaceId={namespaceId}
              nodes={nodes}
              selectedNode={selectedNode}
              selectedRelation={selectedRelation}
              edges={edges}
              readOnly={disabled}
              onChanged={refresh}
              onRemoved={() => {
                setSelectedNodeId(null)
                setSelectedRelationId(null)
                setExtraRelation(null)
                void refresh()
              }}
              onSelectRelation={(relation) => {
                setSelectedNodeId(null)
                setSelectedRelationId(relation.public_id)
                setExtraRelation(relation)
              }}
            />
          </div>
        </div>
      )}

      {!disabled && (
        <QuickImportModal
          graphId={graphId}
          open={importOpen}
          onClose={() => setImportOpen(false)}
          onImported={async (newNodeIds) => {
            await refresh()
            highlight(newNodeIds)
          }}
        />
      )}

      {!disabled && smartImportOpen && (
        <GraphImportSmartModal
          graphId={graphId}
          onClose={() => setSmartImportOpen(false)}
          onImported={async (nodeIds) => {
            await refresh()
            highlight(nodeIds)
          }}
        />
      )}

      {!disabled && (
        <>
          <Drawer
            title={t('v3.namespace.pages.graph.detail.reviewDrawerTitle')}
            width={780}
            open={reviewOpen}
            onClose={() => setReviewOpen(false)}
            destroyOnHidden
          >
            <ReviewPanel
              graphId={graphId}
              namespaceId={graph.namespace_id}
              edges={edges}
              active={reviewOpen}
              onGraphChanged={async (nodePublicId) => {
                await refresh()
                if (nodePublicId !== undefined) highlight([nodePublicId])
              }}
            />
          </Drawer>

          <CreateNodeModal
            graphId={graphId}
            tags={tags}
            open={createOpen}
            onClose={() => setCreateOpen(false)}
            onCreated={async (nodeId) => {
              setCreateOpen(false)
              await refresh()
              highlight([nodeId])
            }}
          />

          <Modal
            title={
              connectPair === null
                ? t('v3.namespace.pages.graph.detail.newRelation')
                : t('v3.namespace.pages.graph.detail.newRelationWithNodes', {
                    from: connectPair.from.name,
                    to: connectPair.to.name,
                  })
            }
            open={connectPair !== null}
            onCancel={() => {
              setConnectPair(null)
              setConnectTypeId(undefined)
            }}
            okText={t('v3.namespace.pages.graph.detail.createRelationButton')}
            okButtonProps={{ disabled: connectTypeId === undefined }}
            onOk={() => void createConnectedRelation()}
            destroyOnHidden
          >
            {compatibleEdges.length === 0 ? (
              <p className="text-body text-[var(--color-warning)]">
                {t('v3.namespace.pages.graph.detail.noCompatibleRelation')}
              </p>
            ) : (
              <div className="mt-4">
                <div className="mb-1 text-small text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.common.relationType')}
                </div>
                <Select
                  className="w-full"
                  value={connectTypeId}
                  onChange={setConnectTypeId}
                  options={compatibleEdges.map((edge) => ({
                    value: edge.edge_id,
                    label: edge.name,
                  }))}
                />
              </div>
            )}
          </Modal>
        </>
      )}
    </div>
  )
}

function CreateNodeModal(props: {
  graphId: string
  tags: GraphTag[]
  open: boolean
  onClose: () => void
  onCreated: (nodeId: string) => Promise<void> | void
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [tagId, setTagId] = useState<number | undefined>()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!props.open) return
    setTagId(undefined)
    setName('')
  }, [props.open])

  const submit = async () => {
    if (tagId === undefined || name.trim() === '') return
    setSaving(true)
    try {
      const created = await createNode(props.graphId, { tag_id: tagId, name: name.trim() })
      message.success(t('v3.namespace.pages.graph.common.nodeCreated'))
      await props.onCreated(created.public_id)
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.createNodeFailed'),
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t('v3.namespace.pages.graph.detail.createNodeTitle')}
      open={props.open}
      onCancel={props.onClose}
      okText={t('v3.namespace.pages.graph.detail.create')}
      confirmLoading={saving}
      okButtonProps={{ disabled: tagId === undefined || name.trim() === '' }}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t('v3.namespace.pages.graph.common.nodeType')}
          <Select
            className="mt-1 w-full"
            placeholder={
              props.tags.length === 0
                ? t('v3.namespace.pages.graph.detail.noTypesHint')
                : t('v3.namespace.pages.graph.detail.selectType')
            }
            value={tagId}
            onChange={setTagId}
            disabled={props.tags.length === 0}
            options={props.tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
          />
        </label>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t('v3.namespace.pages.graph.common.name')}
          <Input
            className="mt-1"
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      </div>
    </Modal>
  )
}

function mergeByPublicId<T extends { public_id: string }>(current: T[], incoming: T[]): T[] {
  const map = new Map(current.map((item) => [item.public_id, item]))
  for (const item of incoming) {
    map.set(item.public_id, item)
  }
  return [...map.values()]
}

function RelationTable(props: { graphId: string; edges: GraphEdge[] }) {
  const { graphId, edges } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [relations, setRelations] = useState<GraphRelation[]>([])
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [subject, setSubject] = useState<string | undefined>()
  const [object, setObject] = useState<string | undefined>()
  const [typeId, setTypeId] = useState<number | undefined>()
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [page, nodePage] = await Promise.all([
        listRelations(graphId, {
          subject,
          object,
          typeId,
          limit: 200,
        }),
        listNodes(graphId, { limit: 200 }),
      ])
      setRelations(page.items)
      setNodes(nodePage.items)
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.detail.loadRelationsFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, message, object, subject, t, typeId])

  useEffect(() => {
    void load()
  }, [load])

  const nodeOptions = nodes.map((node) => ({
    value: node.public_id,
    label: t('v3.namespace.pages.graph.common.nodeOption', {
      name: node.name,
      class: node.class,
    }),
  }))

  return (
    <Card
      title={t('v3.namespace.pages.graph.detail.relationTableTitle')}
      extra={
        <Space wrap>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('v3.namespace.pages.graph.detail.sourcePlaceholder')}
            style={{ width: 220 }}
            value={subject}
            onChange={setSubject}
            options={nodeOptions}
          />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('v3.namespace.pages.graph.detail.targetPlaceholder')}
            style={{ width: 220 }}
            value={object}
            onChange={setObject}
            options={nodeOptions}
          />
          <Select
            allowClear
            placeholder={t('v3.namespace.pages.graph.detail.relationTypePlaceholder')}
            style={{ width: 160 }}
            value={typeId}
            onChange={setTypeId}
            options={edges.map((edge) => ({ value: edge.edge_id, label: edge.name }))}
          />
        </Space>
      }
    >
      <Table
        rowKey="public_id"
        size="small"
        loading={loading}
        dataSource={relations}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        columns={[
          { title: t('v3.namespace.pages.graph.common.relationType'), dataIndex: 'type' },
          {
            title: t('v3.namespace.pages.graph.common.source'),
            render: (_, row: GraphRelation) =>
              nodes.find((node) => node.public_id === row.subject)?.name ?? row.subject,
          },
          {
            title: t('v3.namespace.pages.graph.common.target'),
            render: (_, row: GraphRelation) =>
              nodes.find((node) => node.public_id === row.object)?.name ?? row.object,
          },
          {
            title: t('v3.namespace.pages.graph.common.status'),
            dataIndex: 'status',
            render: (value: string) => (
              <Tag color={value === 'published' ? 'green' : 'gold'}>{statusLabel(value)}</Tag>
            ),
          },
          {
            title: t('v3.namespace.pages.graph.detail.effectivePeriod'),
            render: (_, row) =>
              `${row.valid_from.slice(0, 10)} ~ ${
                row.valid_to
                  ? row.valid_to.slice(0, 10)
                  : t('v3.namespace.pages.graph.detail.present')
              }`,
          },
        ]}
        locale={{
          emptyText: <Empty description={t('v3.namespace.pages.graph.detail.emptyRelations')} />,
        }}
      />
    </Card>
  )
}

/** Fact table with subject/predicate/time filters; reads the namespace fact API. */
function FactTable(props: { graphId: string; namespaceId: string }) {
  const { graphId, namespaceId } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [facts, setFacts] = useState<FactResponse[]>([])
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [subject, setSubject] = useState<string | undefined>()
  const [predicate, setPredicate] = useState('')
  const [includeDeprecated, setIncludeDeprecated] = useState(false)
  const [asOf, setAsOf] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [page, nodePage] = await Promise.all([
        listFacts(namespaceId, {
          subjectId: subject,
          predicate: predicate.trim() === '' ? undefined : predicate.trim(),
          includeDeprecated,
          asOf: asOf === '' ? undefined : new Date(`${asOf}T23:59:59.999Z`).toISOString(),
        }),
        listNodes(graphId, { limit: 200 }),
      ])
      setFacts(page.items)
      setNodes(nodePage.items)
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.detail.loadFactsFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, namespaceId, subject, predicate, includeDeprecated, asOf, message, t])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <Card
      title={t('v3.namespace.pages.graph.detail.factTableTitle')}
      extra={
        <Space wrap>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('v3.namespace.pages.graph.detail.subjectPlaceholder')}
            style={{ width: 220 }}
            value={subject}
            onChange={setSubject}
            options={nodes.map((node) => ({
              value: node.public_id,
              label: t('v3.namespace.pages.graph.common.nodeOption', {
                name: node.name,
                class: node.class,
              }),
            }))}
          />
          <Input
            allowClear
            placeholder={t('v3.namespace.pages.graph.detail.predicatePlaceholder')}
            style={{ width: 160 }}
            value={predicate}
            onChange={(event) => setPredicate(event.target.value)}
          />
          <Input
            type="date"
            style={{ width: 160 }}
            value={asOf}
            onChange={(event) => setAsOf(event.target.value)}
          />
          <Checkbox
            checked={includeDeprecated}
            onChange={(event) => setIncludeDeprecated(event.target.checked)}
          >
            {t('v3.namespace.pages.graph.detail.includeDeprecated')}
          </Checkbox>
        </Space>
      }
    >
      <Table
        rowKey="public_id"
        size="small"
        loading={loading}
        dataSource={facts}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        columns={[
          { title: t('v3.namespace.pages.graph.knowledge.predicate'), dataIndex: 'predicate' },
          {
            title: t('v3.namespace.pages.graph.knowledge.value'),
            render: (_, row: FactResponse) => formatFactValue(row.value),
          },
          {
            title: t('v3.namespace.pages.graph.detail.subjectColumn'),
            render: (_, row: FactResponse) =>
              nodes.find((node) => node.public_id === row.subject)?.name ?? row.subject,
          },
          {
            title: t('v3.namespace.pages.graph.detail.effectivePeriod'),
            render: (_, row: FactResponse) =>
              `${row.valid_from.slice(0, 10)} ~ ${
                row.valid_to
                  ? row.valid_to.slice(0, 10)
                  : t('v3.namespace.pages.graph.detail.present')
              }`,
          },
          {
            title: t('v3.namespace.pages.graph.common.status'),
            dataIndex: 'status',
            render: (value: string) => (
              <Tag color={value === 'published' ? 'green' : 'gold'}>{statusLabel(value)}</Tag>
            ),
          },
          {
            title: t('v3.namespace.pages.graph.common.versionLabel'),
            dataIndex: 'version',
          },
        ]}
        locale={{
          emptyText: <Empty description={t('v3.namespace.pages.graph.detail.emptyFacts')} />,
        }}
      />
    </Card>
  )
}

/** Event table with subject/time filters; as_of means occurred_at <= t. */
function EventTable(props: { graphId: string; namespaceId: string }) {
  const { graphId, namespaceId } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [events, setEvents] = useState<EventResponse[]>([])
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [subject, setSubject] = useState<string | undefined>()
  const [includeDeprecated, setIncludeDeprecated] = useState(false)
  const [asOf, setAsOf] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [page, nodePage] = await Promise.all([
        listEvents(namespaceId, {
          subjectId: subject,
          includeDeprecated,
          asOf: asOf === '' ? undefined : new Date(`${asOf}T23:59:59.999Z`).toISOString(),
        }),
        listNodes(graphId, { limit: 200 }),
      ])
      setEvents(page.items)
      setNodes(nodePage.items)
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.detail.loadEventsFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, namespaceId, subject, includeDeprecated, asOf, message, t])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <Card
      title={t('v3.namespace.pages.graph.detail.eventTableTitle')}
      extra={
        <Space wrap>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('v3.namespace.pages.graph.detail.subjectPlaceholder')}
            style={{ width: 220 }}
            value={subject}
            onChange={setSubject}
            options={nodes.map((node) => ({
              value: node.public_id,
              label: t('v3.namespace.pages.graph.common.nodeOption', {
                name: node.name,
                class: node.class,
              }),
            }))}
          />
          <Input
            type="date"
            style={{ width: 160 }}
            value={asOf}
            onChange={(event) => setAsOf(event.target.value)}
          />
          <Checkbox
            checked={includeDeprecated}
            onChange={(event) => setIncludeDeprecated(event.target.checked)}
          >
            {t('v3.namespace.pages.graph.detail.includeDeprecated')}
          </Checkbox>
        </Space>
      }
    >
      <Table
        rowKey="public_id"
        size="small"
        loading={loading}
        dataSource={events}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        columns={[
          { title: t('v3.namespace.pages.graph.knowledge.eventType'), dataIndex: 'event_type' },
          {
            title: t('v3.namespace.pages.graph.knowledge.occurredAt'),
            dataIndex: 'occurred_at',
            render: (value: string) => new Date(value).toLocaleString(),
          },
          {
            title: t('v3.namespace.pages.graph.detail.subjectColumn'),
            render: (_, row: EventResponse) =>
              nodes.find((node) => node.public_id === row.subject)?.name ?? row.subject,
          },
          {
            title: t('v3.namespace.pages.graph.common.properties'),
            render: (_, row: EventResponse) => JSON.stringify(row.properties),
          },
          {
            title: t('v3.namespace.pages.graph.common.status'),
            dataIndex: 'status',
            render: (value: string) => (
              <Tag color={value === 'published' ? 'green' : 'gold'}>{statusLabel(value)}</Tag>
            ),
          },
          {
            title: t('v3.namespace.pages.graph.common.versionLabel'),
            dataIndex: 'version',
          },
        ]}
        locale={{
          emptyText: <Empty description={t('v3.namespace.pages.graph.detail.emptyEvents')} />,
        }}
      />
    </Card>
  )
}
