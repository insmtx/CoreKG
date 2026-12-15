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
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import type { NamespaceResponse } from '@corekg/contracts'
import { PageState } from '../../components/PageState'
import { color, fontSize, radius, space } from '../../design/tokens'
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
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: space.lg,
        padding: space.xl,
        background: color.bgPage,
        minHeight: '100%',
      }}
    >
      {children}
    </div>
  )
}

function PageHeader({ title, extra }: { title: string; extra?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: space.md }}>
      <Typography.Title level={3} style={{ margin: 0, fontSize: fontSize.title }}>
        {title}
      </Typography.Title>
      <div style={{ marginLeft: 'auto' }}>{extra}</div>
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
            gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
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
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.md }}>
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
      <nav
        aria-label="命名空间导航"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: space.xs,
          padding: space.xs,
          background: color.bgSurface,
          border: `1px solid ${color.border}`,
          borderRadius: radius.card,
        }}
      >
        {SECTIONS.map(([segment, label]) => (
          <NavLink
            key={segment}
            to={`/namespaces/${encodeURIComponent(namespace.id)}/${segment}`}
            style={({ isActive }) => ({
              padding: `${space.sm}px ${space.md}px`,
              borderRadius: radius.control,
              textDecoration: 'none',
              color: isActive ? color.primary : color.textSecondary,
              background: isActive ? color.primaryBg : 'transparent',
              fontSize: fontSize.body,
            })}
          >
            {label}
          </NavLink>
        ))}
      </nav>
      <div
        style={{
          background: color.bgSurface,
          border: `1px solid ${color.border}`,
          borderRadius: radius.card,
          padding: space.lg,
        }}
      >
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

export function NamespaceCapabilitiesPage() {
  const { namespace } = useActiveNamespace()
  if (namespace === undefined) {
    return <PageState kind="forbidden" message="命名空间不存在或你没有访问权限" />
  }
  if (!namespace.is_admin) {
    return <PageState kind="forbidden" message="仅命名空间管理员可以管理能力配置" />
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
      <Typography.Text style={{ color: color.textSecondary }}>
        标签与词表配置按当前命名空间隔离管理。
      </Typography.Text>
      <Space wrap>
        <Link to="/settings/tag-group">标签分类管理</Link>
        <Link to="/settings/tag">标签管理</Link>
        <Link to="/settings/synonym">同义词管理</Link>
        <Link to="/settings/industry-term">行业名词管理</Link>
      </Space>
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
