import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { App, Button, Card, Empty, Select, Skeleton, Space, Table, Tag } from 'antd'
import {
  getGraph,
  listNodes,
  queryGraph,
  type GraphNode,
  type GraphRelation,
  type GraphSubgraph,
  type GraphSummary,
} from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { graphPath } from './paths'
import { GraphCanvas } from './GraphCanvas'

export function SearchRelationshipPage() {
  const [params] = useSearchParams()
  const routeParams = useParams<{ id: string }>()
  const graphId = params.get('id') ?? ''
  const { message } = App.useApp()
  const [graph, setGraph] = useState<GraphSummary | null>(null)
  const namespaceId =
    routeParams.id ?? currentNamespaceId() ?? graph?.namespace_id ?? ''
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [start, setStart] = useState<string | undefined>()
  const [depth, setDepth] = useState(1)
  const [direction, setDirection] = useState<'out' | 'in' | 'both'>('both')
  const [subgraph, setSubgraph] = useState<GraphSubgraph | null>(null)
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)

  const load = useCallback(async () => {
    if (!graphId) return
    setLoading(true)
    try {
      const [info, nodePage] = await Promise.all([
        getGraph(graphId),
        listNodes(graphId, { limit: 200 }),
      ])
      setGraph(info)
      setNodes(nodePage.items)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载图谱失败')
    } finally {
      setLoading(false)
    }
  }, [graphId, message])

  useEffect(() => {
    void load()
  }, [load])

  const search = async () => {
    if (!start) {
      message.warning('请先选择一个起点节点')
      return
    }
    setSearching(true)
    try {
      setSubgraph(await queryGraph(graphId, { start, depth, direction, limit: 300 }))
    } catch (error) {
      message.error(error instanceof Error ? error.message : '关系检索失败')
    } finally {
      setSearching(false)
    }
  }

  if (!graphId) return <div className="p-6">缺少图谱 id</div>
  if (loading) return <Skeleton active className="p-6" />
  if (!graph) return <div className="p-6">图谱不存在或无权访问</div>

  const names = new Map((subgraph?.nodes ?? []).map((node) => [node.public_id, node.name]))

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <Link to={graphPath(namespaceId, 'list')}>← 返回图谱列表</Link>
        <h1 className="text-xl font-semibold">{graph.name} · 实体找关联</h1>
        <Link className="ml-auto" to={graphPath(namespaceId, 'detail', graphId)}>
          查看图谱
        </Link>
      </div>

      <Card className="mb-4">
        <Space wrap>
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="选择起点节点"
            style={{ width: 300 }}
            value={start}
            onChange={setStart}
            options={nodes.map((node) => ({
              value: node.public_id,
              label: `${node.name}（${node.class}）`,
            }))}
          />
          <Select
            value={depth}
            style={{ width: 120 }}
            onChange={setDepth}
            options={[1, 2, 3].map((value) => ({ value, label: `深度 ${value}` }))}
          />
          <Select
            value={direction}
            style={{ width: 120 }}
            onChange={setDirection}
            options={[
              { value: 'both', label: '双向' },
              { value: 'out', label: '只出边' },
              { value: 'in', label: '只入边' },
            ]}
          />
          <Button type="primary" loading={searching} onClick={() => void search()}>
            检索关联
          </Button>
        </Space>
      </Card>

      {subgraph === null ? (
        <Empty description="选择起点后点击检索，会展示该节点周围的关系" />
      ) : (
        <div className="flex flex-col gap-4">
          <Card title={`关联图（${subgraph.nodes.length} 个节点 / ${subgraph.edges.length} 条关系）`}>
            <GraphCanvas nodes={subgraph.nodes} edges={subgraph.edges} selectedId={start} />
          </Card>
          <Card title="关系列表">
            <Table
              rowKey="public_id"
              size="small"
              dataSource={subgraph.edges}
              pagination={{ pageSize: 20, hideOnSinglePage: true }}
              columns={[
                { title: '关系类型', dataIndex: 'type' },
                {
                  title: '起点',
                  render: (_, row: GraphRelation) => names.get(row.subject) ?? row.subject,
                },
                {
                  title: '终点',
                  render: (_, row: GraphRelation) => names.get(row.object) ?? row.object,
                },
                {
                  title: '状态',
                  dataIndex: 'status',
                  render: (value: string) => (
                    <Tag color={value === 'published' ? 'green' : 'gold'}>{value}</Tag>
                  ),
                },
              ]}
            />
          </Card>
        </div>
      )}
    </div>
  )
}
