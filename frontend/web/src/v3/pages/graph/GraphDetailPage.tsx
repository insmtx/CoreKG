import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { App, Card, Empty, Select, Skeleton, Space, Table, Tag, Tabs } from 'antd'
import {
  getGraph,
  listEdges,
  listNodes,
  listRelations,
  type GraphEdge,
  type GraphNode,
  type GraphRelation,
  type GraphSummary,
} from '@/api/v3/domains/graph'
import { NodeExplorer } from './NodeExplorer'
import { ReviewPanel } from './ReviewPanel'

export function GraphDetailPage() {
  const [params] = useSearchParams()
  const graphId = params.get('id') ?? ''
  const { message } = App.useApp()
  const [graph, setGraph] = useState<GraphSummary | null>(null)
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    if (!graphId) return
    setLoading(true)
    try {
      const [info, edgePage] = await Promise.all([getGraph(graphId), listEdges(graphId)])
      setGraph(info)
      setEdges(edgePage.items)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载图谱失败')
    } finally {
      setLoading(false)
    }
  }, [graphId, message])

  useEffect(() => {
    void load()
  }, [load])

  if (!graphId) return <div className="p-6">缺少图谱 id</div>
  if (loading) return <Skeleton active className="p-6" />
  if (!graph) return <div className="p-6">图谱不存在或无权访问</div>

  return (
    <div className="h-full overflow-auto p-6">
      <div className="mb-4 flex items-center gap-4">
        <Link to="/graph">← 返回图谱列表</Link>
        <h1 className="text-xl font-semibold">{graph.name}</h1>
        <Tag color={graph.status === 'active' ? 'green' : 'default'}>{graph.status}</Tag>
        <span className="text-xs text-gray-400">本体版本 v{graph.ontology.version}</span>
        <Link className="ml-auto" to={`/graph/edit?id=${graphId}`}>
          编辑类型与关系类型
        </Link>
      </div>
      {graph.description ? (
        <p className="mb-4 text-sm text-gray-600">{graph.description}</p>
      ) : null}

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
          {
            key: 'review',
            label: '文档抽取与审核',
            children: <ReviewPanel graphId={graphId} spaceId={graph.space_id} edges={edges} />,
          },
        ]}
      />
    </div>
  )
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
