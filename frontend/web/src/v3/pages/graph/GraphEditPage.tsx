import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  App,
  Button,
  Card,
  Form,
  Input,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag as AntTag,
} from 'antd'
import { useTranslation } from 'react-i18next'
import {
  deleteEdge,
  deleteTag,
  getGraph,
  importTemplate,
  listEdges,
  listTags,
  updateGraph,
  type GraphEdge,
  type GraphSummary,
  type GraphTag,
} from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { useNamespacePlugin } from '@/v3/namespace/plugins'
import { PluginDisabledPage } from '../../plugins/PluginRoute'
import { LocalEdgeModal, LocalTagModal } from './LocalOntologyModals'
import { graphPath } from './paths'
import { RecognizeTagsModal } from './RecognizeTagsModal'
import { V3_GRAPH_TEMPLATES } from './templates'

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
  const [profileForm] = Form.useForm<{
    name: string
    description?: string
    prevent_self_review?: boolean
    require_reviewer_role?: 'manager' | 'owner'
  }>()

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
      profileForm.setFieldsValue({
        name: info.name,
        description: info.description,
        prevent_self_review: info.prevent_self_review ?? false,
        require_reviewer_role: info.require_reviewer_role ?? 'manager',
      })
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
          <Form.Item
            name="prevent_self_review"
            label={t('v3.namespace.pages.graph.edit.preventSelfReview')}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <Form.Item
            name="require_reviewer_role"
            label={t('v3.namespace.pages.graph.edit.requireReviewerRole')}
          >
            <Select
              style={{ width: 140 }}
              options={[
                { value: 'manager', label: t('v3.namespace.pages.graph.edit.reviewerRoleManager') },
                { value: 'owner', label: t('v3.namespace.pages.graph.edit.reviewerRoleOwner') },
              ]}
            />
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
      <LocalTagModal
        graphId={graphId}
        value={tagModal}
        onClose={() => setTagModal(null)}
        onSaved={load}
      />
      <LocalEdgeModal
        graphId={graphId}
        tags={tags}
        value={edgeModal}
        onClose={() => setEdgeModal(null)}
        onSaved={load}
      />
    </div>
  )
}

