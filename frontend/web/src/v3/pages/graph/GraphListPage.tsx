import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  App,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Skeleton,
  Tag,
} from 'antd'
import dayjs from 'dayjs'
import { archiveGraph, createGraph, listGraphs, type GraphSummary } from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { graphPath } from './paths'

const STATUS_COLOR: Record<string, string> = {
  draft: 'default',
  active: 'green',
  archived: 'red',
}

export function GraphListPage() {
  const navigate = useNavigate()
  const params = useParams<{ id: string }>()
  const namespaceId = params.id ?? currentNamespaceId() ?? ''
  const { message } = App.useApp()
  const [graphs, setGraphs] = useState<GraphSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [form] = Form.useForm<{ name: string; description?: string }>()

  const load = useCallback(async () => {
    if (namespaceId === '') {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const page = await listGraphs(namespaceId)
      setGraphs(page.items)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载图谱失败')
    } finally {
      setLoading(false)
    }
  }, [message, namespaceId])

  useEffect(() => {
    void load()
  }, [load])

  const submit = async () => {
    const values = await form.validateFields()
    setCreating(true)
    try {
      const created = await createGraph({ ...values, namespaceId })
      message.success('图谱已创建')
      form.resetFields()
      setModalOpen(false)
      setCreating(false)
      navigate(graphPath(namespaceId, 'detail', created.public_id))
    } catch (error) {
      message.error(error instanceof Error ? error.message : '创建失败')
      setCreating(false)
    }
  }

  if (namespaceId === '') {
    return (
      <div className="v3-page v3-page--wide">
        <Empty description="请先选择一个命名空间" />
      </div>
    )
  }

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <div>
          <h1 className="text-title font-semibold">知识图谱</h1>
          <p className="v3-page-subtitle">管理知识图谱的实体类型、关系与文档抽取</p>
        </div>
        <Button type="primary" className="ml-auto" onClick={() => setModalOpen(true)}>
          新建知识图谱
        </Button>
      </div>

      {loading ? (
        <Skeleton active />
      ) : graphs.length === 0 ? (
        <Empty description="还没有图谱，先创建一个" />
      ) : (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))' }}>
          {graphs.map((graph) => (
            <Card
              key={graph.public_id}
              title={
                <Link to={graphPath(namespaceId, 'detail', graph.public_id)}>
                  {graph.name}
                </Link>
              }
              extra={<Tag color={STATUS_COLOR[graph.status] ?? 'default'}>{graph.status}</Tag>}
              actions={[
                <Link key="edit" to={graphPath(namespaceId, 'edit', graph.public_id)}>
                  编辑规则
                </Link>,
                <Link key="search" to={graphPath(namespaceId, 'search', graph.public_id)}>
                  实体找关联
                </Link>,
                <Popconfirm
                  key="archive"
                  title="归档图谱？数据会保留，但不再出现在列表中。"
                  onConfirm={async () => {
                    await archiveGraph(graph.public_id)
                    message.success('已归档')
                    await load()
                  }}
                >
                  <span className="text-[var(--color-danger)]">归档</span>
                </Popconfirm>,
              ]}
            >
              <p className="text-body text-[var(--color-text-secondary)] min-h-[40px]">{graph.description || '暂无描述'}</p>
              <p className="text-small text-[var(--color-text-tertiary)] mt-2">
                更新于 {dayjs(graph.updated_at).format('YYYY-MM-DD HH:mm')}
              </p>
            </Card>
          ))}
        </div>
      )}

      <Modal
        title="新建知识图谱"
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={submit}
        confirmLoading={creating}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" className="mt-4">
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input maxLength={200} placeholder="例如：供应链图谱" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea maxLength={2000} rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
