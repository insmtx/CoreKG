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
import { useTranslation } from 'react-i18next'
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
import { useNamespacePlugin } from '@/v3/namespace/plugins'
import { PluginDisabledPage } from '../../plugins/PluginRoute'
import { graphPath } from './paths'
import { RecognizeTagsModal } from './RecognizeTagsModal'
import { V3_GRAPH_TEMPLATES } from './templates'

const PROPERTY_TYPES = ['string', 'number', 'time', 'bool'] as const

export function GraphEditPage() {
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
  const [tags, setTags] = useState<GraphTag[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [loading, setLoading] = useState(true)

  const [tagModal, setTagModal] = useState<GraphTag | 'new' | null>(null)
  const [recognizeOpen, setRecognizeOpen] = useState(false)
  const [edgeModal, setEdgeModal] = useState<GraphEdge | 'new' | null>(null)
  const [profileForm] = Form.useForm<{ name: string; description?: string }>()

  const load = useCallback(async () => {
    if (disabled || !graphId) {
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
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.loadGraphFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [disabled, graphId, message, profileForm, t])

  useEffect(() => {
    void load()
  }, [load])

  if (disabled) {
    return (
      <div className="v3-page v3-page--wide">
        <PluginDisabledPage namespaceId={namespaceId} pluginKey="semantic.graph" />
      </div>
    )
  }
  if (!graphId) {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.missingId')}</div>
  }
  if (loading) return <Skeleton active className="p-6" />
  if (!graph) {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.notFound')}</div>
  }

  const tagName = (id: number | null) => tags.find((tag) => tag.tag_id === id)?.tag_name ?? '-'

  return (
    <div className="v3-page v3-page--wide">
      <div className="flex items-center gap-4">
        <Link to={graphPath(namespaceId, 'list')}>
          {t('v3.namespace.pages.graph.common.backToList')}
        </Link>
        <Link className="ml-auto" to={graphPath(namespaceId, 'ontology', graphId)}>
          {t('v3.namespace.pages.graph.detail.ontologyView')}
        </Link>
        <Link to={graphPath(namespaceId, 'detail', graphId)}>
          {t('v3.namespace.pages.graph.common.viewGraph')}
        </Link>
      </div>

      <Card title={t('v3.namespace.pages.graph.edit.basicInfo')}>
        <Form
          form={profileForm}
          layout="inline"
          onFinish={async (values) => {
            await updateGraph(graphId, values)
            message.success(t('v3.namespace.pages.graph.common.saved'))
            await load()
          }}
        >
          <Form.Item name="name" label={t('v3.namespace.pages.graph.common.name')} rules={[{ required: true }]}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="description" label={t('v3.namespace.pages.graph.common.description')}>
            <Input maxLength={2000} style={{ width: 360 }} />
          </Form.Item>
          <Button htmlType="submit" type="primary">
            {t('v3.namespace.pages.graph.common.save')}
          </Button>
        </Form>
      </Card>

      <Card
        title={t('v3.namespace.pages.graph.edit.entityTypes')}
        extra={
          <Space>
            <Select
              placeholder={t('v3.namespace.pages.graph.edit.importTemplate')}
              style={{ width: 160 }}
              options={V3_GRAPH_TEMPLATES.map((template) => ({
                value: template.id,
                label: t(`v3.namespace.pages.graph.templates.${template.id}.name`),
              }))}
              onChange={async (id) => {
                const template = V3_GRAPH_TEMPLATES.find((item) => item.id === id)
                if (!template) return
                if (template.tags.length === 0) return
                await importTemplate(graphId, {
                  tags: template.tags,
                  edges: template.edges,
                })
                message.success(t('v3.namespace.pages.graph.edit.templateImported'))
                await load()
              }}
            />
            <Button onClick={() => setRecognizeOpen(true)}>
              {t('v3.namespace.pages.graph.edit.quickRecognize')}
            </Button>
            <Button onClick={() => setTagModal('new')}>
              {t('v3.namespace.pages.graph.edit.createTag')}
            </Button>
          </Space>
        }
      >
        <Table
          rowKey="tag_id"
          dataSource={tags}
          pagination={false}
          columns={[
            { title: t('v3.namespace.pages.graph.common.name'), dataIndex: 'tag_name' },
            { title: t('v3.namespace.pages.graph.common.description'), dataIndex: 'description' },
            {
              title: t('v3.namespace.pages.graph.common.properties'),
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
              title: t('v3.namespace.pages.graph.common.actions'),
              render: (_, row) => (
                <Space>
                  <a onClick={() => setTagModal(row)}>{t('v3.namespace.pages.graph.common.edit')}</a>
                  <Popconfirm
                    title={t('v3.namespace.pages.graph.edit.deleteTagConfirm')}
                    onConfirm={async () => {
                      try {
                        await deleteTag(graphId, row.tag_id)
                        message.success(t('v3.namespace.pages.graph.common.deleted'))
                        await load()
                      } catch (error) {
                        message.error(
                          error instanceof Error
                            ? error.message
                            : t('v3.namespace.pages.graph.common.deleteFailed'),
                        )
                      }
                    }}
                  >
                    <a className="text-[var(--color-danger)]">
                      {t('v3.namespace.pages.graph.common.delete')}
                    </a>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Card
        title={t('v3.namespace.pages.graph.edit.relationTypes')}
        extra={<Button onClick={() => setEdgeModal('new')}>
              {t('v3.namespace.pages.graph.edit.createEdge')}
            </Button>}
      >
        <Table
          rowKey="edge_id"
          dataSource={edges}
          pagination={false}
          columns={[
            { title: t('v3.namespace.pages.graph.common.name'), dataIndex: 'name' },
            {
              title: t('v3.namespace.pages.graph.common.sourceType'),
              render: (_, row) => tagName(row.source_tag_id),
            },
            {
              title: t('v3.namespace.pages.graph.common.targetType'),
              render: (_, row) => tagName(row.target_tag_id),
            },
            {
              title: t('v3.namespace.pages.graph.common.actions'),
              render: (_, row) => (
                <Space>
                  <a onClick={() => setEdgeModal(row)}>{t('v3.namespace.pages.graph.common.edit')}</a>
                  <Popconfirm
                    title={t('v3.namespace.pages.graph.edit.deleteEdgeConfirm')}
                    onConfirm={async () => {
                      try {
                        await deleteEdge(graphId, row.edge_id)
                        message.success(t('v3.namespace.pages.graph.common.deleted'))
                        await load()
                      } catch (error) {
                        message.error(
                          error instanceof Error
                            ? error.message
                            : t('v3.namespace.pages.graph.common.deleteFailed'),
                        )
                      }
                    }}
                  >
                    <a className="text-[var(--color-danger)]">
                      {t('v3.namespace.pages.graph.common.delete')}
                    </a>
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
  const { t } = useTranslation('pages')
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
      title={
        editing
          ? t('v3.namespace.pages.graph.edit.editEntityType')
          : t('v3.namespace.pages.graph.edit.createEntityType')
      }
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
          message.success(t('v3.namespace.pages.graph.common.saved'))
          onClose()
          await onSaved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.saveFailed'),
          )
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item name="name" label={t('v3.namespace.pages.graph.common.name')} rules={[{ required: true }]}>
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="description" label={t('v3.namespace.pages.graph.common.description')}>
          <Input maxLength={2000} />
        </Form.Item>
        <Form.List name="properties">
          {(fields, { add, remove }) => (
            <div className="flex flex-col gap-2">
              <div className="flex items-center">
                <span className="font-medium">
                  {t('v3.namespace.pages.graph.common.properties')}
                </span>
                <Button size="small" className="ml-auto" onClick={() => add({ type: 'string' })}>
                  {t('v3.namespace.pages.graph.edit.addProperty')}
                </Button>
              </div>
              {fields.map((field) => (
                <Space key={field.key} align="baseline">
                  <Form.Item
                    name={[field.name, 'name']}
                    rules={[
                      {
                        required: true,
                        message: t('v3.namespace.pages.graph.common.propertyNameRequired'),
                      },
                    ]}
                    noStyle
                  >
                    <Input placeholder={t('v3.namespace.pages.graph.common.propertyNamePlaceholder')} style={{ width: 140 }} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'type']} noStyle>
                    <Select
                      options={PROPERTY_TYPES.map((value) => ({
                        value,
                        label: t(`v3.namespace.pages.graph.edit.propertyTypes.${value}`),
                      }))}
                      style={{ width: 100 }}
                    />
                  </Form.Item>
                  <Form.Item name={[field.name, 'required']} valuePropName="checked" noStyle>
                    <Select
                      style={{ width: 90 }}
                      options={[
                        { value: true, label: t('v3.namespace.pages.graph.common.required') },
                        { value: false, label: t('v3.namespace.pages.graph.common.optional') },
                      ]}
                    />
                  </Form.Item>
                  <a onClick={() => remove(field.name)}>
                    {t('v3.namespace.pages.graph.common.delete')}
                  </a>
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
  const { t } = useTranslation('pages')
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
      title={
        editing
          ? t('v3.namespace.pages.graph.edit.editRelationType')
          : t('v3.namespace.pages.graph.edit.createRelationType')
      }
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
          message.success(t('v3.namespace.pages.graph.common.saved'))
          onClose()
          await onSaved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.saveFailed'),
          )
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item name="name" label={t('v3.namespace.pages.graph.common.name')} rules={[{ required: true }]}>
          <Input maxLength={64} disabled={editing} />
        </Form.Item>
        <Form.Item
          name="source_tag_id"
          label={t('v3.namespace.pages.graph.common.sourceType')}
        >
          <Select allowClear options={tagOptions} />
        </Form.Item>
        <Form.Item
          name="target_tag_id"
          label={t('v3.namespace.pages.graph.common.targetType')}
        >
          <Select allowClear options={tagOptions} />
        </Form.Item>
      </Form>
    </Modal>
  )
}
