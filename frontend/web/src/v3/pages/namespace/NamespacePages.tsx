import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import type { NamespacePluginResponse, NamespaceResponse } from '@corekg/contracts'
import { PageState } from '../../components/PageState'
import { color, fontSize, space } from '../../design/tokens'
import { useNamespaceStore } from '../../namespace/store'
import {
  createNamespace,
  deleteNamespace,
  listNamespaceDocuments,
  listNamespaceSources,
  listNamespaces,
  updateNamespace,
  type NamespaceDocumentNode,
  type NamespaceSourceRow,
} from '@/api/v3/domains/namespaces'
import {
  listNamespacePlugins,
  updateNamespacePlugin,
} from '@/api/v3/domains/plugins'
import { HttpError } from '@/api/v3/client'

type Failure = { kind: 'forbidden' } | { kind: 'error'; message: string }

function classify(caught: unknown, fallback: string): Failure {
  if (caught instanceof HttpError && caught.status === 403) {
    return { kind: 'forbidden' }
  }
  if (caught instanceof HttpError && caught.status === 401) {
    return { kind: 'error', message: '登录已过期，请重新登录' }
  }
  return {
    kind: 'error',
    message: caught instanceof Error ? caught.message : fallback,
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
      setFailure(classify(caught, '加载命名空间失败'))
    } finally {
      setLoading(false)
    }
  }, [setNamespaces])

  useEffect(() => {
    if (loadOnMount) void refresh()
  }, [loadOnMount, refresh])

  return { namespaces, currentId, loaded, loading, failure, setCurrent, refresh }
}

export function NamespaceListPage() {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const { namespaces, loading, failure, setCurrent, refresh } = useNamespaces()
  const setNamespace = useNamespaceStore((state) => state.upsert)
  const [modalOpen, setModalOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [form] = Form.useForm<{ name: string }>()

  const openNamespace = (namespace: NamespaceResponse) => {
    setCurrent(namespace.id)
    navigate(`/namespaces/${encodeURIComponent(namespace.id)}/overview`)
  }

  async function submitCreate() {
    setCreateError(null)
    const values = await form.validateFields()
    setCreating(true)
    try {
      const created = await createNamespace({ name: values.name.trim() })
      setNamespace(created)
      message.success('命名空间已创建')
      form.resetFields()
      setModalOpen(false)
      openNamespace(created)
    } catch (caught) {
      setCreateError(caught instanceof Error ? caught.message : '创建命名空间失败')
    } finally {
      setCreating(false)
    }
  }

  if (failure?.kind === 'forbidden') {
    return (
      <Shell>
        <PageHeader title="命名空间" />
        <PageState kind="forbidden" message="当前账号无权查看命名空间" />
      </Shell>
    )
  }
  if (failure?.kind === 'error') {
    return (
      <Shell>
        <PageHeader title="命名空间" />
        <PageState kind="error" message={failure.message} onRetry={() => void refresh()} />
      </Shell>
    )
  }

  return (
    <Shell>
      <PageHeader
        title="命名空间"
        extra={
          <Button type="primary" onClick={() => setModalOpen(true)}>
            新建命名空间
          </Button>
        }
      />
      {loading ? (
        <PageState kind="loading" />
      ) : namespaces.length === 0 ? (
        <PageState
          kind="empty"
          title="还没有命名空间，先创建一个"
          action={
            <Button type="primary" onClick={() => setModalOpen(true)}>
              新建命名空间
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
                  {namespace.is_admin ? '管理员' : '成员'}
                </Tag>
              }
              actions={[
                <Button key="open" type="link" onClick={() => openNamespace(namespace)}>
                  进入
                </Button>,
              ]}
            >
              <p style={{ color: color.textSecondary, minHeight: 40, margin: 0 }}>
                {namespace.description || '暂无描述'}
              </p>
              <p style={{ color: color.textTertiary, fontSize: fontSize.small, marginTop: space.sm }}>
                创建于 {new Date(namespace.created_at).toLocaleDateString()}
              </p>
            </Card>
          ))}
        </div>
      )}

      <Modal
        title="新建命名空间"
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submitCreate()}
        okText="创建"
        cancelText="取消"
        confirmLoading={creating}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" style={{ marginTop: space.lg }}>
          <Form.Item
            name="name"
            label="名称"
            rules={[{ required: true, message: '请输入命名空间名称' }]}
          >
            <Input aria-label="名称" maxLength={200} placeholder="例如：产品知识" />
          </Form.Item>
          {createError !== null && <Alert type="error" showIcon message={createError} />}
        </Form>
      </Modal>
    </Shell>
  )
}

const SECTIONS = [
  ['overview', '概览'],
  ['sources', '来源'],
  ['docs', '文档'],
  ['workflows', '工作流'],
  ['capabilities', '能力'],
  ['settings', '设置'],
] as const

export function NamespaceLayout() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { namespaces, loaded, loading, failure, refresh, setCurrent } =
    useNamespaces(!useNamespaceStore.getState().loaded)
  const namespace = useMemo(
    () => namespaces.find((item) => item.id === id),
    [id, namespaces],
  )

  useEffect(() => {
    if (namespace !== undefined) setCurrent(namespace.id)
  }, [namespace, setCurrent])

  const suffix = useMemo(() => {
    const prefix = `/namespaces/${encodeURIComponent(id)}`
    const rest = location.pathname.startsWith(prefix)
      ? location.pathname.slice(prefix.length)
      : ''
    return rest === '' ? '/overview' : rest
  }, [id, location.pathname])

  const [workflowHidden, setWorkflowHidden] = useState(false)
  useEffect(() => {
    if (id === '') return
    let cancelled = false
    setWorkflowHidden(false)
    listNamespacePlugins(id)
      .then((body) => {
        const workflow = body.items.find((item) => item.key === 'processing.workflow')
        if (!cancelled) setWorkflowHidden(workflow?.enabled === false)
      })
      .catch(() => {
        // 后备加载失败时不隐藏入口，避免误伤
        if (!cancelled) setWorkflowHidden(false)
      })
    return () => {
      cancelled = true
    }
  }, [id])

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
        <PageState kind="forbidden" message="当前账号无权访问该命名空间" />
      </Shell>
    )
  }
  if (failure?.kind === 'error') {
    return (
      <Shell>
        <PageState kind="error" message={failure.message} onRetry={() => void refresh()} />
      </Shell>
    )
  }
  if (loaded && namespace === undefined) {
    return (
      <Shell>
        <PageState kind="forbidden" message="命名空间不存在或你没有访问权限" />
      </Shell>
    )
  }
  if (namespace === undefined) {
    return (
      <Shell>
        <PageState kind="loading" />
      </Shell>
    )
  }

  return (
    <Shell>
      <div className="v3-page-header">
        <Typography.Title level={3} style={{ margin: 0, fontSize: fontSize.title }}>
          {namespace.name}
        </Typography.Title>
        <Tag color={namespace.is_admin ? 'blue' : 'default'}>
          {namespace.is_admin ? '管理员' : '成员'}
        </Tag>
        <div style={{ marginLeft: 'auto', minWidth: 220 }}>
          <Select
            aria-label="切换命名空间"
            value={namespace.id}
            style={{ width: '100%' }}
            options={namespaces.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            onChange={(next) => {
              setCurrent(next)
              navigate(`/namespaces/${encodeURIComponent(next)}${suffix}`)
            }}
          />
        </div>
      </div>
      <nav aria-label="命名空间导航" className="v3-tabs">
        {SECTIONS.filter(
          ([segment]) => !(segment === 'workflows' && workflowHidden),
        ).map(([segment, label]) => (
          <NavLink
            key={segment}
            to={`/namespaces/${encodeURIComponent(namespace.id)}/${segment}`}
            className={({ isActive }) => (isActive ? 'active' : undefined)}
          >
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="v3-surface">
        <NamespaceOutlet />
      </div>
    </Shell>
  )
}

function NamespaceOutlet() {
  return <Outlet />
}

function useActiveNamespace(): { id: string; namespace: NamespaceResponse | undefined } {
  const { id = '' } = useParams()
  const namespaces = useNamespaceStore((state) => state.namespaces)
  return { id, namespace: namespaces.find((item) => item.id === id) }
}

export function NamespaceOverviewPage() {
  const { id, namespace } = useActiveNamespace()
  const navigate = useNavigate()
  if (namespace === undefined) {
    return <PageState kind="forbidden" message="命名空间不存在或你没有访问权限" />
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <Descriptions title="概览" bordered column={1}>
        <Descriptions.Item label="名称">{namespace.name}</Descriptions.Item>
        <Descriptions.Item label="描述">{namespace.description || '暂无描述'}</Descriptions.Item>
        <Descriptions.Item label="状态">{namespace.status}</Descriptions.Item>
        <Descriptions.Item label="创建时间">
          {new Date(namespace.created_at).toLocaleString()}
        </Descriptions.Item>
        <Descriptions.Item label="权限">
          {namespace.is_admin ? '管理员（可管理）' : '成员（只读）'}
        </Descriptions.Item>
      </Descriptions>
      <Space wrap>
        <Button onClick={() => navigate(`/namespaces/${encodeURIComponent(id)}/sources`)}>
          查看来源
        </Button>
        <Button onClick={() => navigate(`/namespaces/${encodeURIComponent(id)}/docs`)}>
          查看文档
        </Button>
        {namespace.is_admin && (
          <Button
            type="primary"
            onClick={() => navigate(`/namespaces/${encodeURIComponent(id)}/settings`)}
          >
            命名空间设置
          </Button>
        )}
      </Space>
    </div>
  )
}

function NamespaceSourcesPageContent() {
  const { id } = useParams()
  const [items, setItems] = useState<NamespaceSourceRow[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const refresh = useCallback(async () => {
    if (id === undefined) return
    setLoading(true)
    setFailure(null)
    try {
      const body = await listNamespaceSources(id)
      setItems(body.items)
    } catch (caught) {
      setFailure(classify(caught, '加载来源失败'))
    } finally {
      setLoading(false)
    }
  }, [id])
  useEffect(() => {
    void refresh()
  }, [refresh])
  if (failure?.kind === 'forbidden') return <PageState kind="forbidden" message="无权查看来源" />
  if (failure?.kind === 'error') {
    return <PageState kind="error" message={failure.message} onRetry={() => void refresh()} />
  }
  if (loading) return <PageState kind="loading" />
  if (items.length === 0) return <PageState kind="empty" title="还没有数据来源" />
  const columns: NonNullable<TableProps<NamespaceSourceRow>['columns']> = [
    { title: '名称', dataIndex: 'name' },
    { title: '类型', dataIndex: 'source_type' },
    { title: '状态', dataIndex: 'status' },
  ]
  return (
    <Table<NamespaceSourceRow>
      rowKey="id"
      columns={columns}
      dataSource={items}
      pagination={false}
      locale={{ emptyText: '还没有数据来源' }}
    />
  )
}

export function NamespaceSourcesPage() {
  return <NamespaceSourcesPageContent />
}

function NamespaceDocsPageContent() {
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
      setFailure(classify(caught, '加载文档失败'))
    } finally {
      setLoading(false)
    }
  }, [id])
  useEffect(() => {
    void refresh()
  }, [refresh])
  if (failure?.kind === 'forbidden') return <PageState kind="forbidden" message="无权查看文档" />
  if (failure?.kind === 'error') {
    return <PageState kind="error" message={failure.message} onRetry={() => void refresh()} />
  }
  if (loading) return <PageState kind="loading" />
  if (items.length === 0) return <PageState kind="empty" title="还没有文档" />
  const columns: NonNullable<TableProps<NamespaceDocumentNode>['columns']> = [
    { title: '名称', dataIndex: 'name' },
    {
      title: '类型',
      render: (_, row) => (row.is_dir ? '目录' : '文档'),
    },
  ]
  return (
    <Table<NamespaceDocumentNode>
      rowKey="id"
      columns={columns}
      dataSource={items}
      pagination={false}
      locale={{ emptyText: '还没有文档' }}
    />
  )
}

export function NamespaceDocsPage() {
  return <NamespaceDocsPageContent />
}

export function NamespaceWorkflowsPage() {
  return <PageState kind="empty" title="还没有工作流" />
}

/** ui.entry 到前端路由的映射；未识别的 entry 不渲染链接。 */
const ENTRY_LINKS: Record<string, { label: string; path: (id: string) => string }> = {
  tags: { label: '标签分类管理', path: () => '/settings/tag-group' },
  lexicon: { label: '同义词管理', path: () => '/settings/synonym' },
  qa: { label: '问答知识', path: (id) => `/namespaces/${encodeURIComponent(id)}/docs` },
  excel: { label: 'Excel 数据', path: (id) => `/namespaces/${encodeURIComponent(id)}/docs` },
  graph: { label: '语义图谱', path: () => '/graphs' },
  workflows: {
    label: '工作流',
    path: (id) => `/namespaces/${encodeURIComponent(id)}/workflows`,
  },
  database: {
    label: '数据源管理',
    path: (id) => `/namespaces/${encodeURIComponent(id)}/database`,
  },
}

export function NamespaceCapabilitiesPage() {
  const { id, namespace } = useActiveNamespace()
  const { message } = App.useApp()
  const [plugins, setPlugins] = useState<NamespacePluginResponse[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [savingKey, setSavingKey] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (id === '') return
    setLoading(true)
    setFailure(null)
    try {
      const body = await listNamespacePlugins(id)
      setPlugins(body.items)
    } catch (caught) {
      setFailure(classify(caught, '加载能力插件失败'))
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function toggle(target: NamespacePluginResponse, enabled: boolean) {
    setSavingKey(target.key)
    try {
      const updated = await updateNamespacePlugin(id, target.key, { enabled })
      setPlugins((prev) => prev.map((item) => (item.key === updated.key ? updated : item)))
    } catch (caught) {
      message.error(caught instanceof Error ? caught.message : '更新插件失败，请重试')
    } finally {
      setSavingKey(null)
    }
  }

  if (namespace === undefined) {
    return <PageState kind="forbidden" message="命名空间不存在或你没有访问权限" />
  }
  if (failure?.kind === 'forbidden') {
    return <PageState kind="forbidden" message="无权查看能力配置" />
  }
  if (failure?.kind === 'error') {
    return <PageState kind="error" message={failure.message} onRetry={() => void refresh()} />
  }
  if (loading) return <PageState kind="loading" />
  if (plugins.length === 0) {
    return <PageState kind="empty" title="该命名空间暂无能力插件" />
  }

  const isAdmin = namespace.is_admin
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <Typography.Text style={{ color: color.textSecondary }}>
        能力插件按命名空间启停；停用后对应写入口关闭，已有数据保持只读。
      </Typography.Text>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(min(320px, 100%), 1fr))',
          gap: space.lg,
        }}
      >
        {plugins.map((plugin) => {
          const entry =
            plugin.ui?.entry === undefined ? undefined : ENTRY_LINKS[plugin.ui.entry]
          return (
            <Card
              key={plugin.key}
              size="small"
              title={plugin.key}
              extra={
                isAdmin ? (
                  <Switch
                    size="small"
                    checked={plugin.enabled}
                    loading={savingKey === plugin.key}
                    aria-label={`切换 ${plugin.key}`}
                    onChange={(next) => void toggle(plugin, next)}
                  />
                ) : (
                  <Tag color={plugin.enabled ? 'green' : 'default'}>
                    {plugin.enabled ? '已启用' : '已停用'}
                  </Tag>
                )
              }
            >
              <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
                版本 {plugin.version}
              </Typography.Text>
              <div
                style={{
                  marginTop: space.sm,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: space.xs,
                }}
              >
                {plugin.enabled && entry !== undefined && (
                  <Link to={entry.path(id)}>{entry.label}</Link>
                )}
                {!plugin.enabled && (
                  <Typography.Text
                    style={{ color: color.textTertiary, fontSize: fontSize.small }}
                  >
                    已停用（数据只读）
                  </Typography.Text>
                )}
              </div>
            </Card>
          )
        })}
      </div>
    </div>
  )
}

export function NamespaceSettingsPage() {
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
    return <PageState kind="forbidden" message="命名空间不存在或你没有访问权限" />
  }
  if (!namespace.is_admin) {
    return <PageState kind="forbidden" message="仅命名空间管理员可以修改设置" />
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
      message.success('命名空间已更新')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function archive() {
    try {
      await deleteNamespace(id)
      remove(id)
      message.success('命名空间已归档')
      navigate('/namespaces')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '归档失败')
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg, maxWidth: 640 }}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        命名空间设置
      </Typography.Title>
      <Form form={form} layout="vertical">
        <Form.Item
          name="name"
          label="名称"
          rules={[{ required: true, message: '请输入命名空间名称' }]}
        >
          <Input aria-label="名称" maxLength={200} />
        </Form.Item>
        <Form.Item name="description" label="描述">
          <Input.TextArea aria-label="描述" maxLength={2000} rows={3} />
        </Form.Item>
        {error !== null && <Alert type="error" showIcon message={error} />}
        <Space>
          <Button type="primary" loading={saving} onClick={() => void save()}>
            保存
          </Button>
          <Popconfirm
            title="归档命名空间？"
            description="归档后成员将无法再访问该命名空间。"
            okText="归档"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => void archive()}
          >
            <Button danger>归档</Button>
          </Popconfirm>
        </Space>
      </Form>
    </div>
  )
}
