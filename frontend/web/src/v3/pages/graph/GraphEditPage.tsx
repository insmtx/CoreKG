import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  App,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Table,
  Tag as AntTag,
} from 'antd'
import {
  createEdge,
  createTag,
  deleteEdge,
  deleteTag,
  getGraph,
  importTemplate,
  listEdges,
  listTags,
  updateEdge,
  updateGraph,
  updateTag,
  type GraphEdge,
  type GraphProperty,
  type GraphSummary,
  type GraphTag,
} from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { graphPath } from './paths'
import { RecognizeTagsModal } from './RecognizeTagsModal'

const INDUSTRY_TEMPLATES = [
  {
    name: '空白模板',
    tags: [] as Array<{ name: string; properties: GraphProperty[] }>,
    edges: [] as Array<{ name: string; source?: string; target?: string }>,
  },
  {
    name: '供应链模板',
    tags: [
      { name: 'Supplier', properties: [{ name: 'region', type: 'string' as const, required: false }] },
      { name: 'Product', properties: [{ name: 'sku', type: 'string' as const, required: false }] },
      { name: 'Organization', properties: [] as GraphProperty[] },
    ],
    edges: [
      { name: 'SUPPLIES', source: 'Supplier', target: 'Product' },
      { name: 'PRODUCED_BY', source: 'Product', target: 'Organization' },
    ],
  },
]

const PROPERTY_TYPES = [
  { value: 'string', label: '字符串' },
  { value: 'number', label: '数字' },
  { value: 'time', label: '时间' },
  { value: 'bool', label: '布尔' },
]

export function GraphEditPage() {
  const [params] = useSearchParams()
  const routeParams = useParams<{ id: string }>()
  const graphId = params.get('id') ?? ''
  const { message } = App.useApp()
  const [graph, setGraph] = useState<GraphSummary | null>(null)
  const namespaceId =
    routeParams.id ?? currentNamespaceId() ?? graph?.namespace_id ?? ''
  const [tags, setTags] = useState<GraphTag[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [loading, setLoading] = useState(true)

  const [tagModal, setTagModal] = useState<GraphTag | 'new' | null>(null)
  const [recognizeOpen, setRecognizeOpen] = useState(false)
  const [edgeModal, setEdgeModal] = useState<GraphEdge | 'new' | null>(null)
  const [profileForm] = Form.useForm<{ name: string; description?: string }>()

  const load = useCallback(async () => {
    if (!graphId) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const [info, tagList, edgeList] = await Promise.all([
        getGraph(graphId),
        listTags(graphId),
        listEdges(graphId),
      ])
      setGraph(info)
      setTags(tagList.items)
      setEdges(edgeList.items)
      profileForm.setFieldsValue({ name: info.name, description: info.description })
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [graphId, message, profileForm])

  useEffect(() => {
    void load()
  }, [load])

  if (!graphId) {
    return <div className="p-6">缺少图谱 id</div>
  }
  if (loading) return <Skeleton active className="p-6" />
  if (!graph) return <div className="p-6">图谱不存在或无权访问</div>

  const tagName = (id: number | null) => tags.find((tag) => tag.tag_id === id)?.tag_name ?? '-'

  return (
    <div className="v3-page v3-page--wide">
      <div className="flex items-center gap-4">
        <Link to={graphPath(namespaceId, 'list')}>← 返回图谱列表</Link>
        <Link className="ml-auto" to={graphPath(namespaceId, 'detail', graphId)}>
          查看图谱
        </Link>
      </div>

      <Card title="基本信息">
        <Form
          form={profileForm}
          layout="inline"
          onFinish={async (values) => {
            await updateGraph(graphId, values)
            message.success('已保存')
            await load()
          }}
        >
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input maxLength={2000} style={{ width: 360 }} />
          </Form.Item>
          <Button htmlType="submit" type="primary">
            保存
          </Button>
        </Form>
      </Card>

      <Card
        title="实体类型"
        extra={
          <Space>
            <Select
              placeholder="导入模板"
              style={{ width: 160 }}
              options={INDUSTRY_TEMPLATES.map((template) => ({
                value: template.name,
                label: template.name,
              }))}
              onChange={async (name) => {
                const template = INDUSTRY_TEMPLATES.find((item) => item.name === name)
                if (!template) return
                if (template.tags.length === 0) return
                await importTemplate(graphId, {
                  tags: template.tags,
                  edges: template.edges,
                })
                message.success('模板已导入')
                await load()
              }}
            />
            <Button onClick={() => setRecognizeOpen(true)}>快捷识别</Button>
            <Button onClick={() => setTagModal('new')}>新建类型</Button>
          </Space>
        }
      >
        <Table
          rowKey="tag_id"
          dataSource={tags}
          pagination={false}
          columns={[
            { title: '名称', dataIndex: 'tag_name' },
            { title: '描述', dataIndex: 'description' },
            {
              title: '属性',
              render: (_, row) =>
                row.properties.length === 0
                  ? '-'
                  : row.properties.map((property) => (
                      <AntTag key={property.name}>
                        {property.name}:{property.type}
                        {property.required ? '*' : ''}
                      </AntTag>
                    )),
            },
            {
              title: '操作',
              render: (_, row) => (
                <Space>
                  <a onClick={() => setTagModal(row)}>编辑</a>
                  <Popconfirm
                    title="删除该类型？被实体引用时会失败。"
                    onConfirm={async () => {
                      try {
                        await deleteTag(graphId, row.tag_id)
                        message.success('已删除')
                        await load()
                      } catch (error) {
                        message.error(error instanceof Error ? error.message : '删除失败')
                      }
                    }}
                  >
                    <a className="text-[var(--color-danger)]">删除</a>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Card
        title="关系类型"
        extra={<Button onClick={() => setEdgeModal('new')}>新建关系类型</Button>}
      >
        <Table
          rowKey="edge_id"
          dataSource={edges}
          pagination={false}
          columns={[
            { title: '名称', dataIndex: 'name' },
            { title: '起点类型', render: (_, row) => tagName(row.source_tag_id) },
            { title: '终点类型', render: (_, row) => tagName(row.target_tag_id) },
            {
              title: '操作',
              render: (_, row) => (
                <Space>
                  <a onClick={() => setEdgeModal(row)}>编辑</a>
                  <Popconfirm
                    title="删除该关系类型？"
                    onConfirm={async () => {
                      try {
                        await deleteEdge(graphId, row.edge_id)
                        message.success('已删除')
                        await load()
                      } catch (error) {
                        message.error(error instanceof Error ? error.message : '删除失败')
                      }
                    }}
                  >
                    <a className="text-[var(--color-danger)]">删除</a>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <RecognizeTagsModal
        open={recognizeOpen}
        graphId={graphId}
        namespaceId={graph.namespace_id}
        existingNames={tags.map((tag) => tag.tag_name)}
        onClose={() => setRecognizeOpen(false)}
        onImported={load}
      />
      <TagModal
        graphId={graphId}
        value={tagModal}
        onClose={() => setTagModal(null)}
        onSaved={load}
      />
      <EdgeModal
        graphId={graphId}
        tags={tags}
        value={edgeModal}
        onClose={() => setEdgeModal(null)}
        onSaved={load}
      />
    </div>
  )
}

function TagModal(props: {
  graphId: string
  value: GraphTag | 'new' | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { graphId, value, onClose, onSaved } = props
  const { message } = App.useApp()
  const [form] = Form.useForm<{
    name: string
    description?: string
    properties?: GraphProperty[]
  }>()
  const editing = value !== 'new' && value !== null

  useEffect(() => {
    if (value === null) return
    if (value === 'new') {
      form.resetFields()
      return
    }
    form.setFieldsValue({
      name: value.tag_name,
      description: value.description,
      properties: value.properties,
    })
  }, [form, value])

  return (
    <Modal
      title={editing ? '编辑实体类型' : '新建实体类型'}
      open={value !== null}
      onCancel={onClose}
      destroyOnClose
      onOk={async () => {
        const values = await form.validateFields()
        try {
          if (editing) {
            await updateTag(graphId, value.tag_id, values)
          } else {
            await createTag(graphId, values)
          }
          message.success('已保存')
          onClose()
          await onSaved()
        } catch (error) {
          message.error(error instanceof Error ? error.message : '保存失败')
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item name="name" label="名称" rules={[{ required: true }]}>
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="description" label="描述">
          <Input maxLength={2000} />
        </Form.Item>
        <Form.List name="properties">
          {(fields, { add, remove }) => (
            <div className="flex flex-col gap-2">
              <div className="flex items-center">
                <span className="font-medium">属性</span>
                <Button size="small" className="ml-auto" onClick={() => add({ type: 'string' })}>
                  添加属性
                </Button>
              </div>
              {fields.map((field) => (
                <Space key={field.key} align="baseline">
                  <Form.Item
                    name={[field.name, 'name']}
                    rules={[{ required: true, message: '属性名必填' }]}
                    noStyle
                  >
                    <Input placeholder="属性名" style={{ width: 140 }} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'type']} noStyle>
                    <Select options={PROPERTY_TYPES} style={{ width: 100 }} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'required']} valuePropName="checked" noStyle>
                    <Select
                      style={{ width: 90 }}
                      options={[
                        { value: true, label: '必填' },
                        { value: false, label: '可选' },
                      ]}
                    />
                  </Form.Item>
                  <a onClick={() => remove(field.name)}>删除</a>
                </Space>
              ))}
            </div>
          )}
        </Form.List>
      </Form>
    </Modal>
  )
}

function EdgeModal(props: {
  graphId: string
  tags: GraphTag[]
  value: GraphEdge | 'new' | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { graphId, tags, value, onClose, onSaved } = props
  const { message } = App.useApp()
  const [form] = Form.useForm<{
    name: string
    source_tag_id?: number
    target_tag_id?: number
  }>()
  const editing = value !== 'new' && value !== null

  useEffect(() => {
    if (value === null) return
    if (value === 'new') {
      form.resetFields()
      return
    }
    form.setFieldsValue({
      name: value.name,
      source_tag_id: value.source_tag_id ?? undefined,
      target_tag_id: value.target_tag_id ?? undefined,
    })
  }, [form, value])

  const tagOptions = tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))

  return (
    <Modal
      title={editing ? '编辑关系类型' : '新建关系类型'}
      open={value !== null}
      onCancel={onClose}
      destroyOnClose
      onOk={async () => {
        const values = await form.validateFields()
        try {
          if (editing) {
            await updateEdge(graphId, value.edge_id, {
              source_tag_id: values.source_tag_id ?? null,
              target_tag_id: values.target_tag_id ?? null,
            })
          } else {
            await createEdge(graphId, values)
          }
          message.success('已保存')
          onClose()
          await onSaved()
        } catch (error) {
          message.error(error instanceof Error ? error.message : '保存失败')
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item name="name" label="名称" rules={[{ required: true }]}>
          <Input maxLength={64} disabled={editing} />
        </Form.Item>
        <Form.Item name="source_tag_id" label="起点类型">
          <Select allowClear options={tagOptions} />
        </Form.Item>
        <Form.Item name="target_tag_id" label="终点类型">
          <Select allowClear options={tagOptions} />
        </Form.Item>
      </Form>
    </Modal>
  )
}
