import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  App,
  Button,
  Card,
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
import {
  createNode,
  createRelation,
  getGraph,
  importTemplate,
  listEdges,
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
import { graphPath } from './paths'
import { GraphCanvas } from './GraphCanvas'
import { GraphInspector } from './GraphInspector'
import { NodeExplorer } from './NodeExplorer'
import { QuickImportModal } from './QuickImportModal'
import { ReviewPanel } from './ReviewPanel'
import { V3_GRAPH_TEMPLATES, type GraphTemplate } from './templates'

export function GraphDetailPage() {
  const [params] = useSearchParams()
  const routeParams = useParams<{ id: string }>()
  const graphId = params.get('id') ?? ''
  const { message } = App.useApp()
  const [graph, setGraph] = useState<GraphSummary | null>(null)
  const namespaceId =
    routeParams.id ?? currentNamespaceId() ?? graph?.namespace_id ?? ''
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
        message.error(error instanceof Error ? error.message : '加载图谱失败')
      } finally {
        if (initial) setLoading(false)
      }
    },
    [graphId, message],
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
      message.error(error instanceof Error ? error.message : '展开邻居失败')
    }
  }

  const applyTemplate = async (template: GraphTemplate) => {
    setTemplateBusy(true)
    try {
      await importTemplate(graphId, { tags: template.tags, edges: template.edges })
      message.success(`已应用${template.name}`)
      await refresh()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '应用模板失败')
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
      message.success('关系已创建')
      const ids = [connectPair.from.public_id, connectPair.to.public_id]
      setConnectPair(null)
      setConnectTypeId(undefined)
      await refresh()
      highlight(ids)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '创建关系失败')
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

  if (!graphId) return <div className="p-6">缺少图谱 id</div>
  if (loading) return <Skeleton active className="p-6" />
  if (!graph) return <div className="p-6">图谱不存在或无权访问</div>

  return (
    <div className="v3-page v3-page--wide v3-page--canvas">
      <div className="v3-page-header">
        <Link to={graphPath(namespaceId, 'list')}>← 返回图谱列表</Link>
        <h1 className="text-xl font-semibold">{graph.name}</h1>
        <Tag color={graph.status === 'active' ? 'green' : 'default'}>{graph.status}</Tag>
        <span className="text-small text-[var(--color-text-tertiary)]">本体版本 v{graph.ontology.version}</span>
        <Space className="v3-page-actions" wrap>
          <Button type="primary" onClick={() => setImportOpen(true)}>
            快速添加
          </Button>
          <Button onClick={() => setReviewOpen(true)}>文档抽取</Button>
          <Button onClick={() => setView(view === 'canvas' ? 'table' : 'canvas')}>
            {view === 'canvas' ? '表格视图' : '返回画布'}
          </Button>
          <Link to={graphPath(namespaceId, 'edit', graphId)}>编辑类型与关系类型</Link>
        </Space>
      </div>
      {graph.description ? (
        <p className="v3-page-subtitle">{graph.description}</p>
      ) : null}

      {view === 'table' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Tabs
            items={[
              {
                key: 'nodes',
                label: '节点',
                children: <NodeExplorer graphId={graphId} />,
              },
              {
                key: 'relations',
                label: '关系',
                children: <RelationTable graphId={graphId} edges={edges} />,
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
              onCreateNodeAt={() => setCreateOpen(true)}
              onExpandNode={(node) => void expandNode(node)}
              onConnect={(from, to) => {
                setConnectPair({ from, to })
                setConnectTypeId(undefined)
              }}
            />
            {nodes.length === 0 && (
              <div className="absolute inset-0 flex items-center justify-center bg-[var(--color-bg-surface)]/85 p-6">
                <div className="flex max-w-lg flex-col items-center gap-3 text-center">
                  <Empty description="这个图谱还是空的，从模板或一批数据快速开始" />
                  <div className="text-small text-[var(--color-text-tertiary)]">从模板开始</div>
                  <Space wrap>
                    {V3_GRAPH_TEMPLATES.map((template) => (
                      <Button
                        key={template.name}
                        loading={templateBusy}
                        onClick={() => void applyTemplate(template)}
                      >
                        {template.name}
                      </Button>
                    ))}
                  </Space>
                  <Space wrap>
                    <Button type="primary" onClick={() => setImportOpen(true)}>
                      批量录入
                    </Button>
                    <Button onClick={() => setReviewOpen(true)}>上传文档抽取</Button>
                    <Button onClick={() => setCreateOpen(true)}>手工新建节点</Button>
                  </Space>
                </div>
              </div>
            )}
          </div>
          <div className="w-[380px] shrink-0 overflow-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
            <GraphInspector
              graphId={graphId}
              nodes={nodes}
              selectedNode={selectedNode}
              selectedRelation={selectedRelation}
              edges={edges}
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

      <QuickImportModal
        graphId={graphId}
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={async (newNodeIds) => {
          await refresh()
          highlight(newNodeIds)
        }}
      />

      <Drawer
        title="文档抽取与审核"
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
            ? '新建关系'
            : `新建关系：${connectPair.from.name} → ${connectPair.to.name}`
        }
        open={connectPair !== null}
        onCancel={() => {
          setConnectPair(null)
          setConnectTypeId(undefined)
        }}
        okText="创建关系"
        okButtonProps={{ disabled: connectTypeId === undefined }}
        onOk={() => void createConnectedRelation()}
        destroyOnHidden
      >
        {compatibleEdges.length === 0 ? (
          <p className="text-sm text-orange-500">
            当前两个节点的类型之间还没有匹配的关系类型，请先到“编辑类型与关系类型”添加。
          </p>
        ) : (
          <div className="mt-4">
            <div className="mb-1 text-small text-[var(--color-text-tertiary)]">关系类型</div>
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
      message.success('节点已创建')
      await props.onCreated(created.public_id)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '创建节点失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="手工新建节点"
      open={props.open}
      onCancel={props.onClose}
      okText="创建"
      confirmLoading={saving}
      okButtonProps={{ disabled: tagId === undefined || name.trim() === '' }}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        <label className="text-small text-[var(--color-text-tertiary)]">
          节点类型
          <Select
            className="mt-1 w-full"
            placeholder={props.tags.length === 0 ? '还没有类型，请先选择模板或编辑规则' : '选择类型'}
            value={tagId}
            onChange={setTagId}
            disabled={props.tags.length === 0}
            options={props.tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
          />
        </label>
        <label className="text-small text-[var(--color-text-tertiary)]">
          名称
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
      message.error(error instanceof Error ? error.message : '加载关系失败')
    } finally {
      setLoading(false)
    }
  }, [graphId, message, object, subject, typeId])

  useEffect(() => {
    void load()
  }, [load])

  const nodeOptions = nodes.map((node) => ({
    value: node.public_id,
    label: `${node.name}（${node.class}）`,
  }))

  return (
    <Card
      title="关系统计与检索"
      extra={
        <Space wrap>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="起点节点"
            style={{ width: 220 }}
            value={subject}
            onChange={setSubject}
            options={nodeOptions}
          />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="终点节点"
            style={{ width: 220 }}
            value={object}
            onChange={setObject}
            options={nodeOptions}
          />
          <Select
            allowClear
            placeholder="关系类型"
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
          { title: '关系类型', dataIndex: 'type' },
          {
            title: '起点',
            render: (_, row: GraphRelation) =>
              nodes.find((node) => node.public_id === row.subject)?.name ?? row.subject,
          },
          {
            title: '终点',
            render: (_, row: GraphRelation) =>
              nodes.find((node) => node.public_id === row.object)?.name ?? row.object,
          },
          {
            title: '状态',
            dataIndex: 'status',
            render: (value: string) => (
              <Tag color={value === 'published' ? 'green' : 'gold'}>{value}</Tag>
            ),
          },
          {
            title: '生效期',
            render: (_, row) =>
              `${row.valid_from.slice(0, 10)} ~ ${row.valid_to ? row.valid_to.slice(0, 10) : '现在'}`,
          },
        ]}
        locale={{ emptyText: <Empty description="没有符合条件的关系" /> }}
      />
    </Card>
  )
}
