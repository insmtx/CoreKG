import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Alert, App, Button, Popconfirm, Space, Table, Tabs, Tag, Typography } from 'antd'
import type { TableProps } from 'antd'
import type { DatabaseConnectionResponse } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { HttpError } from '@/api/v3/client'
import {
  createDatabaseConnection,
  deleteDatabaseConnection,
  listDatabaseConnections,
  testDatabaseConnection,
  updateDatabaseConnection,
} from '@/api/v3/domains/database'
import { PageState } from '../../components/PageState'
import { color, fontSize, space } from '../../design/tokens'
import { useNamespacePlugin, useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import { ConnectionFormModal, createRequestFromForm, type ConnectionFormValues } from './database/ConnectionFormModal'
import { GrantsPanel } from './database/GrantsPanel'
import { RequestsPanel } from './database/RequestsPanel'
import { SchemaBrowser } from './database/SchemaBrowser'
import { SqlWorkspace } from './database/SqlWorkspace'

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

const STATUS_LABELS: Record<DatabaseConnectionResponse['status'], string> = {
  active: '启用',
  disabled: '停用',
  deleted: '已删除',
}

export function DatabaseConnectionsPage() {
  const { id = '' } = useParams()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const loaded = useNamespaceStore((state) => state.loaded)
  const namespace = namespaces.find((item) => item.id === id)
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const databasePlugin = useNamespacePlugin(id, 'source.database')
  const databaseEnabled = databasePlugin?.enabled === true
  const pluginsResolved = pluginEntry !== undefined && pluginEntry.loaded && !pluginEntry.loading

  const [connections, setConnections] = useState<DatabaseConnectionResponse[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [reload, setReload] = useState(0)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<DatabaseConnectionResponse | null>(null)
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(() => setReload((count) => count + 1), [])

  useEffect(() => {
    if (id !== '') void loadPlugins(id)
  }, [id, loadPlugins])

  useEffect(() => {
    if (id === '') return
    let cancelled = false
    setLoading(true)
    setFailure(null)
    void (async () => {
      try {
        const body = await listDatabaseConnections(id)
        if (!cancelled) setConnections(body.items)
      } catch (caught) {
        if (!cancelled) setFailure(classify(caught, '加载数据库连接失败'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id, reload])

  const canManage = namespace?.is_admin === true && databaseEnabled
  const selected = connections.find((item) => item.id === selectedId) ?? null

  useEffect(() => {
    if (selectedId !== null && !connections.some((item) => item.id === selectedId)) {
      setSelectedId(null)
    }
  }, [connections, selectedId])

  async function runTest(connection: DatabaseConnectionResponse) {
    try {
      const body = await testDatabaseConnection(id, connection.id)
      if (body.connection_status === 'valid') {
        message.success('连接测试通过')
      } else {
        message.error(body.failure_reason !== '' ? body.failure_reason : '连接测试失败')
      }
    } catch (caught) {
      message.error(caught instanceof Error ? caught.message : '连接测试失败')
    }
  }

  async function remove(connection: DatabaseConnectionResponse) {
    try {
      await deleteDatabaseConnection(id, connection.id)
      message.success('数据库连接已删除')
      refresh()
    } catch (caught) {
      message.error(caught instanceof Error ? caught.message : '删除数据库连接失败')
    }
  }

  async function submitModal(values: ConnectionFormValues) {
    if (saving) return
    let request
    try {
      request = createRequestFromForm(values)
    } catch (caught) {
      message.error(caught instanceof Error ? caught.message : '表清单格式不正确')
      return
    }
    setSaving(true)
    try {
      if (editing !== null) {
        await updateDatabaseConnection(id, editing.id, {
          ...(request.name === undefined ? {} : { name: request.name }),
          dsn_ref: request.dsn_ref,
          ...(request.schema_name === undefined ? {} : { schema_name: request.schema_name }),
          allowed_tables: request.allowed_tables,
        })
        message.success('数据库连接已更新')
      } else {
        await createDatabaseConnection(id, request)
        message.success('数据库连接已创建')
      }
      setModalOpen(false)
      refresh()
    } catch (caught) {
      message.error(caught instanceof Error ? caught.message : '保存数据库连接失败')
    } finally {
      setSaving(false)
    }
  }

  if (namespace === undefined) {
    return loaded ? (
      <PageState kind="forbidden" message="命名空间不存在或你没有访问权限" />
    ) : (
      <PageState kind="loading" />
    )
  }
  if (failure?.kind === 'forbidden') {
    return <PageState kind="forbidden" message="无权查看数据库连接" />
  }
  if (failure?.kind === 'error') {
    return <PageState kind="error" message={failure.message} onRetry={refresh} />
  }
  if (loading) return <PageState kind="loading" />

  const connectionColumns: NonNullable<TableProps<DatabaseConnectionResponse>['columns']> = [
    { title: '名称', dataIndex: 'name' },
    { title: '驱动', dataIndex: 'driver' },
    {
      title: '状态',
      dataIndex: 'status',
      render: (_, row) => (
        <Tag color={row.status === 'active' ? 'green' : 'default'}>
          {STATUS_LABELS[row.status]}
        </Tag>
      ),
    },
    { title: 'DSN 引用', dataIndex: 'dsn_ref' },
    {
      title: '最近测试',
      key: 'last_test',
      render: (_, row) =>
        row.last_test_ok === null ? (
          <span style={{ color: color.textTertiary }}>未测试</span>
        ) : (
          <Space size={space.xs}>
            <Tag color={row.last_test_ok ? 'green' : 'red'}>
              {row.last_test_ok ? '成功' : '失败'}
            </Tag>
            {row.last_tested_at !== null && (
              <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
                {row.last_tested_at}
              </Typography.Text>
            )}
          </Space>
        ),
    },
    {
      title: '表白名单',
      key: 'allowed_tables',
      render: (_, row) =>
        row.allowed_tables.length === 0 ? (
          <Tag>整 Schema（不限制）</Tag>
        ) : (
          <span>{row.allowed_tables.map((table) => table.name).join(', ')}</span>
        ),
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, row) => (
        <Space size={space.xs}>
          <Button type="link" size="small" onClick={() => setSelectedId(row.id)}>
            浏览
          </Button>
          {canManage && (
            <Button
              type="link"
              size="small"
              onClick={() => {
                setEditing(row)
                setModalOpen(true)
              }}
            >
              编辑
            </Button>
          )}
          {canManage && (
            <Button type="link" size="small" onClick={() => void runTest(row)}>
              测试
            </Button>
          )}
          {canManage && (
            <Popconfirm
              title="删除数据库连接？"
              description="删除后该连接的白名单配置将不可用。"
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => void remove(row)}
            >
              <Button type="link" size="small" danger>
                删除
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <div className="v3-page-header">
        <Typography.Title level={4} style={{ margin: 0, fontSize: fontSize.section }}>
          数据库连接
        </Typography.Title>
        {canManage && (
          <div className="v3-page-actions">
            <Button
              type="primary"
              onClick={() => {
                setEditing(null)
                setModalOpen(true)
              }}
            >
              新建连接
            </Button>
          </div>
        )}
      </div>
      <Typography.Text style={{ color: color.textSecondary }}>
        连接只保存环境变量引用（DSN 引用），不保存明文连接串；浏览与只读查询对所有成员开放。
      </Typography.Text>
      {pluginsResolved && !databaseEnabled && (
        <Alert
          type="warning"
          showIcon
          message={t('v3.namespace.pluginState.disabledReadOnly', {
            name: t('v3.namespace.pluginNames.sourceDatabase'),
          })}
          action={
            namespace.is_admin ? (
              <Link to={`/namespaces/${encodeURIComponent(id)}/capabilities`}>
                {t('v3.namespace.pluginState.goCapabilities')}
              </Link>
            ) : undefined
          }
        />
      )}
      <Alert
        type="warning"
        showIcon
        message="只读 SQL 不是数据库权限边界，生产连接必须使用只读数据库账号。"
      />
      <Tabs
        items={[
          {
            key: 'connections',
            label: '连接管理',
            children: (
              <>
                {connections.length === 0 ? (
                  <PageState
                    kind="empty"
                    title={
                      canManage ? '还没有数据库连接，先新建一个' : '该命名空间还没有数据库连接'
                    }
                    action={
                      canManage ? (
                        <Button
                          type="primary"
                          onClick={() => {
                            setEditing(null)
                            setModalOpen(true)
                          }}
                        >
                          新建连接
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <Table<DatabaseConnectionResponse>
                    rowKey="id"
                    columns={connectionColumns}
                    dataSource={connections}
                    pagination={false}
                    locale={{ emptyText: '还没有数据库连接' }}
                  />
                )}

                {selected !== null && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: space.md,
                      marginTop: space.lg,
                    }}
                  >
                    <Space>
                      <Typography.Text strong>当前连接：{selected.name}</Typography.Text>
                      <Button size="small" onClick={() => setSelectedId(null)}>
                        关闭浏览
                      </Button>
                    </Space>
                    <SchemaBrowser namespaceId={id} connection={selected} />
                    <SqlWorkspace
                      namespaceId={id}
                      connection={selected}
                      canWrite={canManage}
                    />
                  </div>
                )}
              </>
            ),
          },
          {
            key: 'requests',
            label: '审批请求',
            children: (
              <RequestsPanel
                namespaceId={id}
                connections={connections}
                canManage={canManage}
              />
            ),
          },
          {
            key: 'grants',
            label: '授权管理',
            children: (
              <GrantsPanel namespaceId={id} connections={connections} canManage={canManage} />
            ),
          },
        ]}
      />

      <ConnectionFormModal
        open={modalOpen && canManage}
        editing={editing}
        saving={saving}
        namespaceId={id}
        onCancel={() => setModalOpen(false)}
        onSubmit={submitModal}
      />
    </div>
  )
}
