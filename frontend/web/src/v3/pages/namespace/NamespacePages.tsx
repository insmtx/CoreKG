import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, Outlet, useNavigate, useParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import { useTranslation } from 'react-i18next'
import type { NamespacePluginResponse, NamespaceResponse } from '@corekg/contracts'
import { PageState } from '../../components/PageState'
import { color, fontSize, space } from '../../design/tokens'
import { useNamespaceStore } from '../../namespace/store'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { getPluginCatalogEntry } from '../../plugins/catalog'
import { CreateNamespaceModal } from '../../shell/CreateNamespaceModal'
import {
  deleteNamespace,
  listNamespaceDocuments,
  listNamespaceSources,
  listNamespaces,
  updateNamespace,
  type NamespaceDocumentNode,
  type NamespaceSourceRow,
} from '@/api/v3/domains/namespaces'
import { HttpError } from '@/api/v3/client'

type Failure = { kind: 'forbidden' } | { kind: 'error'; reason: string }

function classify(caught: unknown, fallback: string): Failure {
  if (caught instanceof HttpError && caught.status === 403) {
    return { kind: 'forbidden' }
  }
  return {
    kind: 'error',
    reason: caught instanceof Error && caught.message !== '' ? caught.message : fallback,
  }
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="v3-page">{children}</div>
}

function PageHeader({ title, extra }: { title: string; extra?: ReactNode }) {
  return (
    <div className="v3-page-header">
      <Typography.Title level={3} style={{ margin: 0, fontSize: fontSize.title }}>
        {title}
      </Typography.Title>
      <div className="v3-page-actions">{extra}</div>
    </div>
  )
}

function useNamespaces(loadOnMount = true) {
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentId = useNamespaceStore((state) => state.currentId)
  const loaded = useNamespaceStore((state) => state.loaded)
  const setNamespaces = useNamespaceStore((state) => state.setNamespaces)
  const setCurrent = useNamespaceStore((state) => state.setCurrent)
  const [loading, setLoading] = useState(loadOnMount)
  const [failure, setFailure] = useState<Failure | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setFailure(null)
    try {
      const body = await listNamespaces()
      setNamespaces(body.items)
    } catch (caught) {
      setFailure(classify(caught, ''))
    } finally {
      setLoading(false)
    }
  }, [setNamespaces])

  useEffect(() => {
    if (loadOnMount) void refresh()
  }, [loadOnMount, refresh])

  return { namespaces, currentId, loaded, loading, failure, setCurrent, refresh }
}

function useNamespacePlugins(namespaceId: string) {
  const entry = useNamespacePluginsStore((state) => state.entries[namespaceId])
  const load = useNamespacePluginsStore((state) => state.load)
  useEffect(() => {
    if (namespaceId === '') return
    if (entry === undefined || (!entry.loaded && !entry.loading)) {
      void load(namespaceId)
    }
  }, [entry, load, namespaceId])
  return entry
}

function hasPluginEntry(plugin: NamespacePluginResponse): boolean {
  return getPluginCatalogEntry(plugin.key)?.entry !== undefined || plugin.ui?.entry !== undefined
}

export function NamespaceListPage() {
  const { t } = useTranslation('pages')
  const navigate = useNavigate()
  const { namespaces, loading, failure, setCurrent, refresh } = useNamespaces()
  const [modalOpen, setModalOpen] = useState(false)

  const openNamespace = (namespace: NamespaceResponse) => {
    setCurrent(namespace.id)
    navigate(`/namespaces/${encodeURIComponent(namespace.id)}/overview`)
  }

  if (failure?.kind === 'forbidden') {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.list.title')} />
        <PageState kind="forbidden" message={t('v3.namespace.pages.list.forbidden')} />
      </Shell>
    )
  }
  if (failure?.kind === 'error') {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.list.title')} />
        <PageState
          kind="error"
          message={t('v3.namespace.pages.list.loadError', { reason: failure.reason })}
          onRetry={() => void refresh()}
        />
      </Shell>
    )
  }

  return (
    <Shell>
      <PageHeader
        title={t('v3.namespace.pages.list.title')}
        extra={
          <Button type="primary" onClick={() => setModalOpen(true)}>
            {t('v3.namespace.pages.list.create')}
          </Button>
        }
      />
      {loading ? (
        <PageState kind="loading" />
      ) : namespaces.length === 0 ? (
        <PageState
          kind="empty"
          title={t('v3.namespace.pages.list.emptyTitle')}
          action={
            <Button type="primary" onClick={() => setModalOpen(true)}>
              {t('v3.namespace.pages.list.create')}
            </Button>
          }
        />
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))',
            gap: space.lg,
          }}
        >
          {namespaces.map((namespace) => (
            <Card
              key={namespace.id}
              title={namespace.name}
              extra={
                <Tag color={namespace.is_admin ? 'blue' : 'default'}>
                  {t(
                    namespace.is_admin
                      ? 'v3.namespace.roles.admin'
                      : 'v3.namespace.roles.member',
                  )}
                </Tag>
              }
              actions={[
                <Button key="open" type="link" onClick={() => openNamespace(namespace)}>
                  {t('v3.namespace.pages.list.enter')}
                </Button>,
              ]}
            >
              <p style={{ color: color.textSecondary, minHeight: 40, margin: 0 }}>
                {namespace.description || t('v3.namespace.pages.list.noDescription')}
              </p>
              <p style={{ color: color.textTertiary, fontSize: fontSize.small, marginTop: space.sm }}>
                {t('v3.namespace.pages.list.createdAt', {
                  date: new Date(namespace.created_at).toLocaleDateString(),
                })}
              </p>
            </Card>
          ))}
        </div>
      )}

      <CreateNamespaceModal
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onCreated={(created) => {
          setModalOpen(false)
          openNamespace(created)
        }}
      />
    </Shell>
  )
}

export function NamespaceLayout() {
  const { t } = useTranslation('pages')
  const { id = '' } = useParams()
  const currentId = useNamespaceStore((state) => state.currentId)
  const { namespaces, loaded, loading, failure, refresh, setCurrent } =
    useNamespaces(!useNamespaceStore.getState().loaded)
  const namespace = useMemo(
    () => namespaces.find((item) => item.id === id),
    [id, namespaces],
  )

  useEffect(() => {
    if (namespace !== undefined && currentId !== namespace.id) {
      setCurrent(namespace.id)
    }
  }, [namespace, currentId, setCurrent])

  if (loading) {
    return (
      <Shell>
        <PageState kind="loading" />
      </Shell>
    )
  }
  if (failure?.kind === 'forbidden') {
    return (
      <Shell>
        <PageState kind="forbidden" message={t('v3.namespace.pages.list.forbidden')} />
      </Shell>
    )
  }
  if (failure?.kind === 'error') {
    return (
      <Shell>
        <PageState
          kind="error"
          message={t('v3.namespace.pages.list.loadError', { reason: failure.reason })}
          onRetry={() => void refresh()}
        />
      </Shell>
    )
  }
  if (loaded && namespace === undefined) {
    return (
      <Shell>
        <PageState kind="forbidden" message={t('v3.namespace.pages.overview.notFound')} />
      </Shell>
    )
  }
  if (namespace === undefined || currentId !== id) {
    return (
      <Shell>
        <PageState kind="loading" />
      </Shell>
    )
  }

  return (
    <Shell>
      <Outlet />
    </Shell>
  )
}

function useActiveNamespace(): { id: string; namespace: NamespaceResponse | undefined } {
  const { id = '' } = useParams()
  const namespaces = useNamespaceStore((state) => state.namespaces)
  return { id, namespace: namespaces.find((item) => item.id === id) }
}

export function NamespaceOverviewPage() {
  const { t } = useTranslation('pages')
  const { id, namespace } = useActiveNamespace()
  const navigate = useNavigate()
  const pluginEntry = useNamespacePlugins(id)
  if (namespace === undefined) {
    return <PageState kind="forbidden" message={t('v3.namespace.pages.overview.notFound')} />
  }
  const enabledCapabilities = (pluginEntry?.items ?? [])
    .filter((plugin) => plugin.enabled && hasPluginEntry(plugin))
    .map((plugin) => {
      const catalog = getPluginCatalogEntry(plugin.key)
      return { key: plugin.key, name: catalog === undefined ? plugin.key : t(catalog.nameKey) }
    })
  const status =
    namespace.status === 'active'
      ? t('v3.namespace.pages.overview.statusActive')
      : namespace.status === 'archived'
        ? t('v3.namespace.pages.overview.statusArchived')
        : namespace.status
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <Descriptions title={t('v3.namespace.pages.overview.title')} bordered column={1}>
        <Descriptions.Item label={t('v3.namespace.pages.overview.name')}>
          {namespace.name}
        </Descriptions.Item>
        <Descriptions.Item label={t('v3.namespace.pages.overview.description')}>
          {namespace.description || t('v3.namespace.pages.overview.noDescription')}
        </Descriptions.Item>
        <Descriptions.Item label={t('v3.namespace.pages.overview.status')}>
          {status}
        </Descriptions.Item>
        <Descriptions.Item label={t('v3.namespace.pages.overview.createdAt')}>
          {new Date(namespace.created_at).toLocaleString()}
        </Descriptions.Item>
        <Descriptions.Item label={t('v3.namespace.pages.overview.permission')}>
          {t(
            namespace.is_admin
              ? 'v3.namespace.pages.overview.adminPermission'
              : 'v3.namespace.pages.overview.memberPermission',
          )}
        </Descriptions.Item>
      </Descriptions>
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
        <Typography.Text strong>{t('v3.namespace.pages.overview.enabledCapabilities')}</Typography.Text>
        {enabledCapabilities.length === 0 ? (
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.overview.noCapabilities')}
          </Typography.Text>
        ) : (
          <Space wrap>
            {enabledCapabilities.map((capability) => (
              <Tag key={capability.key}>{capability.name}</Tag>
            ))}
          </Space>
        )}
      </div>
      <Space wrap>
        <Button onClick={() => navigate(`/namespaces/${encodeURIComponent(id)}/sources`)}>
          {t('v3.namespace.pages.overview.viewSources')}
        </Button>
        <Button onClick={() => navigate(`/namespaces/${encodeURIComponent(id)}/docs`)}>
          {t('v3.namespace.pages.overview.viewDocs')}
        </Button>
        {namespace.is_admin && (
          <Button
            type="primary"
            onClick={() => navigate(`/namespaces/${encodeURIComponent(id)}/settings`)}
          >
            {t('v3.namespace.pages.overview.settings')}
          </Button>
        )}
        <Link to={`/namespaces/${encodeURIComponent(id)}/capabilities`}>
          {t('v3.namespace.pages.overview.manageCapabilities')}
        </Link>
      </Space>
    </div>
  )
}

function NamespaceSourcesPageContent() {
  const { t } = useTranslation('pages')
  const { id, namespace } = useActiveNamespace()
  const pluginEntry = useNamespacePlugins(id)
  const [items, setItems] = useState<NamespaceSourceRow[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const refresh = useCallback(async () => {
    if (id === '') return
    setLoading(true)
    setFailure(null)
    try {
      const body = await listNamespaceSources(id)
      setItems(body.items)
    } catch (caught) {
      setFailure(classify(caught, ''))
    } finally {
      setLoading(false)
    }
  }, [id])
  useEffect(() => {
    void refresh()
  }, [refresh])

  const pluginsLoading =
    pluginEntry === undefined || (!pluginEntry.loaded && pluginEntry.loading)

  if (failure?.kind === 'forbidden') {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.sources.title')} />
        <PageState kind="forbidden" message={t('v3.namespace.pages.sources.forbidden')} />
      </Shell>
    )
  }
  if (failure?.kind === 'error') {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.sources.title')} />
        <PageState
          kind="error"
          message={t('v3.namespace.pages.sources.loadError', { reason: failure.reason })}
          onRetry={() => void refresh()}
        />
      </Shell>
    )
  }
  if (loading || pluginsLoading) return <PageState kind="loading" />

  const plugins = pluginEntry?.items ?? []
  const enabledSourcePlugins = plugins.filter(
    (plugin) => plugin.key.startsWith('source.') && plugin.enabled,
  )
  const pluginsResolved =
    pluginEntry !== undefined && pluginEntry.loaded && pluginEntry.error === null
  if (pluginsResolved && enabledSourcePlugins.length === 0) {
    const isAdmin = namespace?.is_admin === true
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.sources.title')} />
        <PageState
          kind="empty"
          title={t(
            isAdmin
              ? 'v3.namespace.pages.sources.emptyDisabledAdmin'
              : 'v3.namespace.pages.sources.emptyDisabledMember',
          )}
          action={
            isAdmin ? (
              <Link to={`/namespaces/${encodeURIComponent(id)}/capabilities`}>
                <Button type="primary">
                  {t('v3.namespace.pages.sources.emptyDisabledAdminAction')}
                </Button>
              </Link>
            ) : undefined
          }
        />
      </Shell>
    )
  }
  if (items.length === 0) {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.sources.title')} />
        <PageState kind="empty" title={t('v3.namespace.pages.sources.empty')} />
      </Shell>
    )
  }
  const availableTypes = enabledSourcePlugins
    .map((plugin) => {
      const catalog = getPluginCatalogEntry(plugin.key)
      return catalog === undefined ? plugin.key : t(catalog.nameKey)
    })
    .join(', ')
  const columns: NonNullable<TableProps<NamespaceSourceRow>['columns']> = [
    { title: t('v3.namespace.pages.sources.name'), dataIndex: 'name' },
    {
      title: t('v3.namespace.pages.sources.type'),
      dataIndex: 'source_type',
      render: (value: string) => {
        const plugin = plugins.find((item) => item.key === `source.${value}`)
        const disabled = plugin !== undefined && !plugin.enabled
        return (
          <Space size={4}>
            <span>{value}</span>
            {disabled && <Tag>{t('v3.namespace.pages.sources.disabledSourceType')}</Tag>}
          </Space>
        )
      },
    },
    { title: t('v3.namespace.pages.sources.status'), dataIndex: 'status' },
  ]
  return (
    <Shell>
      <PageHeader title={t('v3.namespace.pages.sources.title')} />
      <p className="v3-page-subtitle">
        {enabledSourcePlugins.length === 0
          ? t('v3.namespace.pages.sources.noAvailableTypes')
          : t('v3.namespace.pages.sources.availableTypes', {
              types: availableTypes === '' ? t('v3.namespace.pages.sources.noTypes') : availableTypes,
            })}
      </p>
      <Table<NamespaceSourceRow>
        rowKey="id"
        columns={columns}
        dataSource={items}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('v3.namespace.pages.sources.empty') }}
      />
    </Shell>
  )
}

export function NamespaceSourcesPage() {
  return <NamespaceSourcesPageContent />
}

function NamespaceDocsPageContent() {
  const { t } = useTranslation('pages')
  const { id } = useParams()
  const [items, setItems] = useState<NamespaceDocumentNode[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const refresh = useCallback(async () => {
    if (id === undefined) return
    setLoading(true)
    setFailure(null)
    try {
      const body = await listNamespaceDocuments(id)
      setItems(body.items)
    } catch (caught) {
      setFailure(classify(caught, ''))
    } finally {
      setLoading(false)
    }
  }, [id])
  useEffect(() => {
    void refresh()
  }, [refresh])
  if (failure?.kind === 'forbidden') {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.docs.title')} />
        <PageState kind="forbidden" message={t('v3.namespace.pages.docs.forbidden')} />
      </Shell>
    )
  }
  if (failure?.kind === 'error') {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.docs.title')} />
        <PageState
          kind="error"
          message={t('v3.namespace.pages.docs.loadError', { reason: failure.reason })}
          onRetry={() => void refresh()}
        />
      </Shell>
    )
  }
  if (loading) return <PageState kind="loading" />
  if (items.length === 0) {
    return (
      <Shell>
        <PageHeader title={t('v3.namespace.pages.docs.title')} />
        <PageState kind="empty" title={t('v3.namespace.pages.docs.empty')} />
      </Shell>
    )
  }
  const columns: NonNullable<TableProps<NamespaceDocumentNode>['columns']> = [
    { title: t('v3.namespace.pages.docs.name'), dataIndex: 'name' },
    {
      title: t('v3.namespace.pages.docs.type'),
      render: (_, row) =>
        row.is_dir
          ? t('v3.namespace.pages.docs.folder')
          : t('v3.namespace.pages.docs.document'),
    },
  ]
  return (
    <Shell>
      <PageHeader title={t('v3.namespace.pages.docs.title')} />
      <Table<NamespaceDocumentNode>
        rowKey="id"
        columns={columns}
        dataSource={items}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('v3.namespace.pages.docs.empty') }}
      />
    </Shell>
  )
}

export function NamespaceDocsPage() {
  return <NamespaceDocsPageContent />
}

export { CapabilitiesPage as NamespaceCapabilitiesPage } from './CapabilitiesPage'

export function NamespaceSettingsPage() {
  const { t } = useTranslation('pages')
  const { id, namespace } = useActiveNamespace()
  const navigate = useNavigate()
  const { message } = App.useApp()
  const upsert = useNamespaceStore((state) => state.upsert)
  const remove = useNamespaceStore((state) => state.remove)
  const [form] = Form.useForm<{ name: string; description: string }>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (namespace !== undefined) {
      form.setFieldsValue({
        name: namespace.name,
        description: namespace.description,
      })
    }
  }, [form, namespace])

  if (namespace === undefined) {
    return <PageState kind="forbidden" message={t('v3.namespace.pages.settings.notFound')} />
  }
  if (!namespace.is_admin) {
    return <PageState kind="forbidden" message={t('v3.namespace.pages.settings.forbidden')} />
  }

  async function save() {
    setError(null)
    const values = await form.validateFields()
    setSaving(true)
    try {
      const updated = await updateNamespace(id, {
        name: values.name.trim(),
        description: values.description ?? '',
      })
      upsert(updated)
      message.success(t('v3.namespace.pages.settings.saved'))
    } catch (caught) {
      setError(
        t('v3.namespace.pages.settings.saveFailed', {
          reason: caught instanceof Error ? caught.message : '',
        }),
      )
    } finally {
      setSaving(false)
    }
  }

  async function archive() {
    try {
      await deleteNamespace(id)
      remove(id)
      message.success(t('v3.namespace.pages.settings.archived'))
      navigate('/namespaces')
    } catch (caught) {
      setError(
        t('v3.namespace.pages.settings.archiveFailed', {
          reason: caught instanceof Error ? caught.message : '',
        }),
      )
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg, maxWidth: 640 }}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        {t('v3.namespace.pages.settings.title')}
      </Typography.Title>
      <Form form={form} layout="vertical">
        <Form.Item
          name="name"
          label={t('v3.namespace.pages.settings.name')}
          rules={[{ required: true, message: t('v3.namespace.pages.settings.nameRequired') }]}
        >
          <Input aria-label={t('v3.namespace.pages.settings.name')} maxLength={200} />
        </Form.Item>
        <Form.Item
          name="description"
          label={t('v3.namespace.pages.settings.description')}
        >
          <Input.TextArea
            aria-label={t('v3.namespace.pages.settings.description')}
            maxLength={2000}
            rows={3}
          />
        </Form.Item>
        {error !== null && <Alert type="error" showIcon message={error} />}
        <Space>
          <Button type="primary" loading={saving} onClick={() => void save()}>
            {saving
              ? t('v3.namespace.pages.settings.saving')
              : t('v3.namespace.pages.settings.save')}
          </Button>
          <Popconfirm
            title={t('v3.namespace.pages.settings.archiveTitle')}
            description={t('v3.namespace.pages.settings.archiveDescription')}
            okText={t('v3.namespace.pages.settings.archiveOk')}
            cancelText={t('v3.namespace.pages.settings.cancel')}
            okButtonProps={{ danger: true }}
            onConfirm={() => void archive()}
          >
            <Button danger>{t('v3.namespace.pages.settings.archive')}</Button>
          </Popconfirm>
        </Space>
      </Form>
    </div>
  )
}
