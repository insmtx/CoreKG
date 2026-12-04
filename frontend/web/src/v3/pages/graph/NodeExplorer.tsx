import { useCallback, useEffect, useState } from 'react'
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
import {
  createNode,
  createRelation,
  getNode,
  listEdges,
  listNodes,
  listTags,
  neighbors,
  type GraphEdge,
  type GraphNode,
  type GraphNodeDetail,
  type GraphSubgraph,
  type GraphTag,
} from '@/api/v3/domains/graph'
import { GraphCanvas } from './GraphCanvas'

export function NodeExplorer(props: { graphId: string }) {
  const { graphId } = props
  const { message } = App.useApp()
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [tags, setTags] = useState<GraphTag[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [tagId, setTagId] = useState<number | undefined>()
  const [detail, setDetail] = useState<GraphNodeDetail | null>(null)
  const [subgraph, setSubgraph] = useState<GraphSubgraph | null>(null)
  const [nodeModal, setNodeModal] = useState(false)
  const [relationModal, setRelationModal] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [nodePage, tagPage, edgePage] = await Promise.all([
        listNodes(graphId, { q: q || undefined, tagId, limit: 200 }),
        listTags(graphId),
        listEdges(graphId),
      ])
      setNodes(nodePage.items)
      setTags(tagPage.items)
      setEdges(edgePage.items)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载节点失败')
    } finally {
      setLoading(false)
    }
  }, [graphId, message, q, tagId])

  useEffect(() => {
    void load()
  }, [load])

  const openNode = useCallback(
    async (node: GraphNode) => {
      setSubgraph(null)
      try {
        setDetail(await getNode(graphId, node.public_id))
      } catch (error) {
        message.error(error instanceof Error ? error.message : '加载节点详情失败')
      }
    },
    [graphId, message],
  )

  const expand = async () => {
    if (!detail) return
    try {
      setSubgraph(
        await neighbors(graphId, detail.public_id, { depth: 1, direction: 'both', limit: 100 }),
      )
    } catch (error) {
      message.error(error instanceof Error ? error.message : '展开邻居失败')
    }
  }

  const nameOf = (publicId: string) =>
    nodes.find((node) => node.public_id === publicId)?.name ?? publicId

  return (
    <div className="flex flex-col gap-3">
      <Space wrap>
        <Input.Search
          placeholder="搜索节点名称"
          allowClear
          style={{ width: 240 }}
          onSearch={setQ}
        />
        <Select
          allowClear
          placeholder="按类型筛选"
          style={{ width: 180 }}
          value={tagId}
          onChange={setTagId}
          options={tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
        />
        <Button onClick={() => setNodeModal(true)}>新建节点</Button>
        <Button onClick={() => setRelationModal(true)} disabled={nodes.length < 2}>
          新建关系
        </Button>
        <Button onClick={() => void load()}>刷新</Button>
      </Space>

      <Table
        rowKey="public_id"
        loading={loading}
        dataSource={nodes}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        onRow={(row) => ({ onClick: () => void openNode(row) })}
        columns={[
          { title: '名称', dataIndex: 'name' },
          { title: '类型', dataIndex: 'class' },
          {
            title: '状态',
            dataIndex: 'status',
            render: (value: string) => (
              <Tag color={value === 'published' ? 'green' : 'gold'}>{value}</Tag>
            ),
          },
          {
            title: '属性',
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
        locale={{ emptyText: <Empty description="还没有节点，可以新建或先做抽取" /> }}
      />

      <Drawer
        width={620}
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail === null ? '' : `${detail.name}（${detail.class}）`}
        extra={
          <Button onClick={() => void expand()} disabled={detail === null}>
            展开邻居
          </Button>
        }
      >
        {detail !== null && (
          <div className="flex flex-col gap-4">
            <Space>
              <Tag color={detail.status === 'published' ? 'green' : 'gold'}>{detail.status}</Tag>
              <span className="text-xs text-gray-400">版本 {detail.version}</span>
            </Space>
            <div>
              <Typography.Text strong>属性</Typography.Text>
              <pre className="mt-1 bg-gray-50 p-2 text-xs">
                {JSON.stringify(detail.properties, null, 2)}
              </pre>
            </div>
            <div>
              <Typography.Text strong>发出的关系</Typography.Text>
              {detail.outgoing.length === 0 ? (
                <p className="text-sm text-gray-400">无</p>
              ) : (
                <ul className="mt-1">
                  {detail.outgoing.map((relation) => (
                    <li key={relation.public_id} className="text-sm">
                      {relation.type} → {nameOf(relation.object)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Typography.Text strong>收到的关系</Typography.Text>
              {detail.incoming.length === 0 ? (
                <p className="text-sm text-gray-400">无</p>
              ) : (
                <ul className="mt-1">
                  {detail.incoming.map((relation) => (
                    <li key={relation.public_id} className="text-sm">
                      {nameOf(relation.subject)} → {relation.type}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Typography.Text strong>证据</Typography.Text>
              {detail.evidence.length === 0 ? (
                <p className="text-sm text-gray-400">无</p>
              ) : (
                <ul className="mt-1 flex flex-col gap-2">
                  {detail.evidence.map((item) => (
                    <li key={item.public_id} className="bg-gray-50 p-2 text-xs">
                      {item.content}
                      {item.page === null ? null : (
                        <span className="ml-2 text-gray-400">第 {item.page} 页</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {subgraph !== null && (
              <div>
                <Typography.Text strong>邻居视图</Typography.Text>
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
  const { message } = App.useApp()
  const [form] = Form.useForm<{ tag_id: number; name: string; properties?: string }>()

  return (
    <Modal
      title="新建节点"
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
          message.success('节点已创建')
          form.resetFields()
          props.onClose()
          await props.onSaved()
        } catch (error) {
          message.error(error instanceof Error ? error.message : '创建失败')
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item name="tag_id" label="类型" rules={[{ required: true, message: '请选择类型' }]}>
          <Select
            options={props.tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
          />
        </Form.Item>
        <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
          <Input maxLength={200} />
        </Form.Item>
        <Form.Item
          name="properties"
          label="属性（JSON 对象，可空）"
          rules={[{ validator: jsonValidator }]}
        >
          <Input.TextArea rows={4} placeholder='{"region": "华东"}' />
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
  const { message } = App.useApp()
  const [form] = Form.useForm<{
    type_id: number
    subject: string
    object: string
    properties?: string
  }>()

  const nodeOptions = props.nodes.map((node) => ({
    value: node.public_id,
    label: `${node.name}（${node.class}）`,
  }))

  return (
    <Modal
      title="新建关系"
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
          message.success('关系已创建')
          form.resetFields()
          props.onClose()
          await props.onSaved()
        } catch (error) {
          message.error(error instanceof Error ? error.message : '创建失败')
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item
          name="type_id"
          label="关系类型"
          rules={[{ required: true, message: '请选择关系类型' }]}
        >
          <Select options={props.edges.map((edge) => ({ value: edge.edge_id, label: edge.name }))} />
        </Form.Item>
        <Form.Item name="subject" label="起点" rules={[{ required: true, message: '请选择起点' }]}>
          <Select showSearch optionFilterProp="label" options={nodeOptions} />
        </Form.Item>
        <Form.Item name="object" label="终点" rules={[{ required: true, message: '请选择终点' }]}>
          <Select showSearch optionFilterProp="label" options={nodeOptions} />
        </Form.Item>
        <Form.Item
          name="properties"
          label="属性（JSON 对象，可空）"
          rules={[{ validator: jsonValidator }]}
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

function jsonValidator(_: unknown, value: string | undefined) {
  if (value === undefined || value.trim() === '') return Promise.resolve()
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return Promise.reject(new Error('请输入 JSON 对象'))
    }
    return Promise.resolve()
  } catch {
    return Promise.reject(new Error('JSON 格式不正确'))
  }
}
