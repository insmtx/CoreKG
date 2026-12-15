import { useEffect, useState } from 'react'
import { App, Button, Empty, Input, Select, Space, Tag, Typography } from 'antd'
import {
  deprecate,
  getNode,
  updateNode,
  updateRelation,
  type GraphEdge,
  type GraphNode,
  type GraphNodeDetail,
  type GraphRelation,
} from '@/api/v3/domains/graph'

export function GraphInspector(props: {
  graphId: string
  nodes: GraphNode[]
  selectedNode: GraphNode | null
  selectedRelation: GraphRelation | null
  edges: GraphEdge[]
  onChanged: () => Promise<void> | void
  onRemoved: () => void
  onSelectRelation: (relation: GraphRelation) => void
}) {
  const { graphId, selectedNode, selectedRelation } = props
  if (selectedRelation !== null) {
    return (
      <RelationInspector
        graphId={graphId}
        relation={selectedRelation}
        nodes={props.nodes}
        edges={props.edges}
        onChanged={props.onChanged}
        onRemoved={props.onRemoved}
      />
    )
  }
  if (selectedNode !== null) {
    return (
      <NodeInspector
        graphId={graphId}
        node={selectedNode}
        nodes={props.nodes}
        onChanged={props.onChanged}
        onRemoved={props.onRemoved}
        onSelectRelation={props.onSelectRelation}
      />
    )
  }
  return (
    <div className="p-6">
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description="点击节点或关系查看和编辑；双击空白新建节点，双击节点展开邻居"
      />
    </div>
  )
}

function NodeInspector(props: {
  graphId: string
  node: GraphNode
  nodes: GraphNode[]
  onChanged: () => Promise<void> | void
  onRemoved: () => void
  onSelectRelation: (relation: GraphRelation) => void
}) {
  const { graphId, node } = props
  const { message, modal } = App.useApp()
  const [detail, setDetail] = useState<GraphNodeDetail | null>(null)
  const [name, setName] = useState(node.name)
  const [propertiesText, setPropertiesText] = useState(() => formatProperties(node.properties))
  const [saving, setSaving] = useState(false)

  const reloadDetail = async () => {
    try {
      setDetail(await getNode(graphId, node.public_id))
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载节点详情失败')
    }
  }

  useEffect(() => {
    setName(node.name)
    setPropertiesText(formatProperties(node.properties))
    setDetail(null)
    void reloadDetail()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphId, node.public_id, node.version])

  const save = async () => {
    let properties: Record<string, unknown>
    try {
      properties = parseProperties(propertiesText)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '属性格式不正确')
      return
    }
    setSaving(true)
    try {
      await updateNode(graphId, node.public_id, { name, properties })
      message.success('节点已更新')
      await props.onChanged()
      await reloadDetail()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '更新失败')
    } finally {
      setSaving(false)
    }
  }

  const remove = () => {
    const relationCount = (detail?.outgoing.length ?? 0) + (detail?.incoming.length ?? 0)
    modal.confirm({
      title: `移除节点「${node.name}」？`,
      content:
        relationCount > 0
          ? `该节点关联 ${relationCount} 条已发布关系，移除后这些关系将无法在画布上使用。`
          : '节点将被标记为已废弃，数据保留可追溯。',
      okText: '移除',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deprecate(graphId, {
            target_type: 'entity',
            target_public_id: node.public_id,
            reason: 'removed from canvas',
          })
          message.success('节点已移除')
          props.onRemoved()
        } catch (error) {
          message.error(error instanceof Error ? error.message : '移除失败')
        }
      },
    })
  }

  const nodeName = (publicId: string) =>
    props.nodes.find((item) => item.public_id === publicId)?.name ?? publicId

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <div className="mb-1 flex items-center gap-2">
          <Typography.Text strong>节点</Typography.Text>
          <Tag>{node.class}</Tag>
          <Tag color={node.status === 'published' ? 'green' : 'gold'}>{node.status}</Tag>
          <span className="text-xs text-gray-400">v{node.version}</span>
        </div>
      </div>
      <label className="text-xs text-gray-500">
        名称
        <Input className="mt-1" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="text-xs text-gray-500">
        属性（JSON 对象，整体替换）
        <Input.TextArea
          className="mt-1"
          rows={5}
          value={propertiesText}
          onChange={(event) => setPropertiesText(event.target.value)}
        />
      </label>
      <Space>
        <Button type="primary" loading={saving} disabled={name.trim() === ''} onClick={() => void save()}>
          保存
        </Button>
        <Button danger onClick={remove}>
          移除节点
        </Button>
      </Space>

      {detail !== null && (
        <>
          <div>
            <Typography.Text strong>关系</Typography.Text>
            {detail.outgoing.length + detail.incoming.length === 0 ? (
              <p className="mt-1 text-xs text-gray-400">暂无关系</p>
            ) : (
              <ul className="mt-1 flex flex-col gap-1 text-sm">
                {detail.outgoing.map((relation) => (
                  <li key={relation.public_id}>
                    <a onClick={() => props.onSelectRelation(relation)}>
                      {relation.type} → {nodeName(relation.object)}
                    </a>
                  </li>
                ))}
                {detail.incoming.map((relation) => (
                  <li key={relation.public_id}>
                    <a onClick={() => props.onSelectRelation(relation)}>
                      {nodeName(relation.subject)} → {relation.type}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <Typography.Text strong>证据</Typography.Text>
            {detail.evidence.length === 0 ? (
              <p className="mt-1 text-xs text-gray-400">暂无证据</p>
            ) : (
              <ul className="mt-1 flex flex-col gap-2">
                {detail.evidence.map((item) => (
                  <li key={item.public_id} className="rounded bg-gray-50 p-2 text-xs">
                    {item.content}
                    {item.page === null ? null : (
                      <span className="ml-2 text-gray-400">第 {item.page} 页</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function RelationInspector(props: {
  graphId: string
  relation: GraphRelation
  nodes: GraphNode[]
  edges: GraphEdge[]
  onChanged: () => Promise<void> | void
  onRemoved: () => void
}) {
  const { graphId, relation } = props
  const { message, modal } = App.useApp()
  const [typeId, setTypeId] = useState(relation.type_id)
  const [propertiesText, setPropertiesText] = useState(() => formatProperties(relation.properties))
  const [validFrom, setValidFrom] = useState(relation.valid_from.slice(0, 10))
  const [validTo, setValidTo] = useState(relation.valid_to ? relation.valid_to.slice(0, 10) : '')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setTypeId(relation.type_id)
    setPropertiesText(formatProperties(relation.properties))
    setValidFrom(relation.valid_from.slice(0, 10))
    setValidTo(relation.valid_to ? relation.valid_to.slice(0, 10) : '')
  }, [relation.public_id, relation.version, relation.type_id, relation.properties, relation.valid_from, relation.valid_to])

  const save = async () => {
    let properties: Record<string, unknown>
    try {
      properties = parseProperties(propertiesText)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '属性格式不正确')
      return
    }
    setSaving(true)
    try {
      await updateRelation(graphId, relation.public_id, {
        type_id: typeId,
        properties,
        valid_from: new Date(`${validFrom}T00:00:00.000Z`).toISOString(),
        valid_to: validTo === '' ? null : new Date(`${validTo}T00:00:00.000Z`).toISOString(),
      })
      message.success('关系已更新')
      await props.onChanged()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '更新失败')
    } finally {
      setSaving(false)
    }
  }

  const remove = () => {
    modal.confirm({
      title: '移除关系？',
      content: '关系将被标记为已废弃，数据保留可追溯。',
      okText: '移除',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deprecate(graphId, {
            target_type: 'relation',
            target_public_id: relation.public_id,
            reason: 'removed from canvas',
          })
          message.success('关系已移除')
          props.onRemoved()
        } catch (error) {
          message.error(error instanceof Error ? error.message : '移除失败')
        }
      },
    })
  }

  const nodeName = (publicId: string) =>
    props.nodes.find((item) => item.public_id === publicId)?.name ?? publicId

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-2">
        <Typography.Text strong>关系</Typography.Text>
        <Tag color={relation.status === 'published' ? 'green' : 'gold'}>{relation.status}</Tag>
        <span className="text-xs text-gray-400">v{relation.version}</span>
      </div>
      <div className="text-sm">
        {nodeName(relation.subject)} → {nodeName(relation.object)}
      </div>
      <label className="text-xs text-gray-500">
        关系类型
        <Select
          className="mt-1 w-full"
          value={typeId}
          onChange={setTypeId}
          options={props.edges.map((edge) => ({ value: edge.edge_id, label: edge.name }))}
        />
      </label>
      <label className="text-xs text-gray-500">
        属性（JSON 对象，整体替换）
        <Input.TextArea
          className="mt-1"
          rows={4}
          value={propertiesText}
          onChange={(event) => setPropertiesText(event.target.value)}
        />
      </label>
      <div className="flex gap-2">
        <label className="flex-1 text-xs text-gray-500">
          生效起始
          <Input
            className="mt-1"
            type="date"
            value={validFrom}
            onChange={(event) => setValidFrom(event.target.value)}
          />
        </label>
        <label className="flex-1 text-xs text-gray-500">
          生效截止（可空）
          <Input
            className="mt-1"
            type="date"
            value={validTo}
            onChange={(event) => setValidTo(event.target.value)}
          />
        </label>
      </div>
      <Space>
        <Button type="primary" loading={saving} onClick={() => void save()}>
          保存
        </Button>
        <Button danger onClick={remove}>
          移除关系
        </Button>
      </Space>
    </div>
  )
}

function formatProperties(properties: Record<string, unknown>): string {
  return Object.keys(properties).length === 0 ? '{}' : JSON.stringify(properties, null, 2)
}

function parseProperties(raw: string): Record<string, unknown> {
  if (raw.trim() === '') return {}
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('属性必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}
