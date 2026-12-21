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
import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import { archiveGraph, createGraph, listGraphs, type GraphSummary } from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { useNamespacePlugin } from '@/v3/namespace/plugins'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { statusLabel } from '../../status'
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
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const plugin = useNamespacePlugin(namespaceId, 'semantic.graph')
  const disabled = plugin !== undefined && !plugin.enabled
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
      message.error(
        error instanceof Error ? error.message : t('v3.namespace.pages.graph.list.loadFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [message, namespaceId, t])

  useEffect(() => {
    void load()
  }, [load])

  const submit = async () => {
    const values = await form.validateFields()
    setCreating(true)
    try {
      const created = await createGraph({ ...values, namespaceId })
      message.success(t('v3.namespace.pages.graph.list.created'))
      form.resetFields()
      setModalOpen(false)
      setCreating(false)
      navigate(graphPath(namespaceId, 'detail', created.public_id))
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t('v3.namespace.pages.graph.common.createFailed'),
      )
      setCreating(false)
    }
  }

  if (namespaceId === '') {
    return (
      <div className="v3-page v3-page--wide">
        <Empty description={t('v3.namespace.pages.graph.list.selectNamespace')} />
      </div>
    )
  }

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <div>
          <h1 className="text-title font-semibold">{t('v3.namespace.pages.graph.list.title')}</h1>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.graph.list.subtitle')}</p>
        </div>
        {!disabled && (
          <Button type="primary" className="ml-auto" onClick={() => setModalOpen(true)}>
            {t('v3.namespace.pages.graph.list.create')}
          </Button>
        )}
      </div>

      {disabled && <DisabledPluginNotice namespaceId={namespaceId} pluginKey="semantic.graph" />}

      {loading ? (
        <Skeleton active />
      ) : graphs.length === 0 ? (
        <Empty description={t('v3.namespace.pages.graph.list.empty')} />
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
              extra={<Tag color={STATUS_COLOR[graph.status] ?? 'default'}>{statusLabel(graph.status)}</Tag>}
              actions={
                disabled
                  ? [
                      <Link key="search" to={graphPath(namespaceId, 'search', graph.public_id)}>
                        {t('v3.namespace.pages.graph.list.findRelations')}
                      </Link>,
                    ]
                  : [
                      <Link key="edit" to={graphPath(namespaceId, 'edit', graph.public_id)}>
                        {t('v3.namespace.pages.graph.list.editRules')}
                      </Link>,
                      <Link key="search" to={graphPath(namespaceId, 'search', graph.public_id)}>
                        {t('v3.namespace.pages.graph.list.findRelations')}
                      </Link>,
                      <Popconfirm
                        key="archive"
                        title={t('v3.namespace.pages.graph.list.archiveConfirm')}
                        onConfirm={async () => {
                          await archiveGraph(graph.public_id)
                          message.success(t('v3.namespace.pages.graph.list.archived'))
                          await load()
                        }}
                      >
                        <span className="text-[var(--color-danger)]">
                          {t('v3.namespace.pages.graph.list.archive')}
                        </span>
                      </Popconfirm>,
                    ]
              }
            >
              <p className="text-body text-[var(--color-text-secondary)] min-h-[40px]">
                {graph.description || t('v3.namespace.pages.graph.list.noDescription')}
              </p>
              <p className="text-small text-[var(--color-text-tertiary)] mt-2">
                {t('v3.namespace.pages.graph.list.updatedAt', {
                  time: dayjs(graph.updated_at).format('YYYY-MM-DD HH:mm'),
                })}
              </p>
            </Card>
          ))}
        </div>
      )}

      <Modal
        title={t('v3.namespace.pages.graph.list.createTitle')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={submit}
        confirmLoading={creating}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" className="mt-4">
          <Form.Item
            name="name"
            label={t('v3.namespace.pages.graph.common.name')}
            rules={[{ required: true, message: t('v3.namespace.pages.graph.list.nameRequired') }]}
          >
            <Input maxLength={200} placeholder={t('v3.namespace.pages.graph.list.namePlaceholder')} />
          </Form.Item>
          <Form.Item name="description" label={t('v3.namespace.pages.graph.common.description')}>
            <Input.TextArea maxLength={2000} rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
