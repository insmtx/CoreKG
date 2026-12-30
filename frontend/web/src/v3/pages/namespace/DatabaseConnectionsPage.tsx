import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Alert, App, Button, Popconfirm, Space, Table, Tag, Typography } from 'antd'
import type { TableProps } from 'antd'
import type { DatabaseConnectionResponse, SourceResponse } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { HttpError } from '@/api/v3/client'
import {
  createDatabaseConnection,
  deleteDatabaseConnection,
  listDatabaseConnections,
  testDatabaseConnection,
  updateDatabaseConnection,
} from '@/api/v3/domains/database'
import { createSource, listSources, triggerSourceSync } from '@/api/v3/domains/sources'
import { PageState } from '../../components/PageState'
import { color, fontSize, space } from '../../design/tokens'
import { statusLabel } from '../../status'
import { useNamespacePlugin, useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import { ConnectionFormModal, createRequestFromForm, type ConnectionFormValues } from './database/ConnectionFormModal'
import { SchemaBrowser } from './database/SchemaBrowser'
import { SqlWorkspace } from './database/SqlWorkspace'

type Failure = { kind: 'forbidden' } | { kind: 'error'; message: string }

function configConnectionId(config: unknown): string | undefined {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return undefined
  const value = (config as Record<string, unknown>).connection_id
  return typeof value === 'string' ? value : undefined
}

function linkedKnowledgeSource(
  sources: SourceResponse[],
  connectionId: string,
): SourceResponse | undefined {
  return sources.find(
    (source) =>
      source.source_type === 'database' &&
      source.status !== 'deleted' &&
      configConnectionId(source.config) === connectionId,
  )
}

function sourceSyncLabel(status: SourceResponse['sync_status']): string {
  if (status === 'syncing') return '同步中'
  if (status === 'succeeded') return '已同步'
  if (status === 'failed') return '同步失败'
  return '待同步'
}

function sourceSyncColor(status: SourceResponse['sync_status']): string {
  if (status === 'syncing') return 'processing'
  if (status === 'succeeded') return 'green'
  if (status === 'failed') return 'red'
  return 'default'
}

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
  const [sources, setSources] = useState<SourceResponse[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [reload, setReload] = useState(0)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<DatabaseConnectionResponse | null>(null)
  const [saving, setSaving] = useState(false)
  const [sourceBusyId, setSourceBusyId] = useState<string | null>(null)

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
        const [body, sourceBody] = await Promise.all([
          listDatabaseConnections(id),
          listSources(id).catch(() => ({ items: [] as SourceResponse[] })),
        ])
        if (!cancelled) {
          setConnections(body.items)
          setSources(sourceBody.items)
        }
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
  const syncing = sources.some((source) => source.sync_status === 'syncing')

  useEffect(() => {
    if (id === '' || !syncing) return
    const timer = window.setInterval(() => {
      void listSources(id)
        .then((body) => setSources(body.items))
        .catch(() => undefined)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [id, syncing])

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

  async function connectKnowledgeSource(connection: DatabaseConnectionResponse) {
    if (sourceBusyId !== null) return
    if (connection.allowed_tables.length === 0) {
      message.warning('请先编辑连接，在“表白名单”中配置至少一张表')
      return
    }
    setSourceBusyId(connection.id)
    try {
      const created = await createSource({
        namespace_id: id,
        source_type: 'database',
        name: `数据库·${connection.name}`.slice(0, 128),
        config: { connection_id: connection.id, sync_mode: 'table', batch_size: 200 },
      })
      await triggerSourceSync(created.id)
      setSources((items) => [
        ...items.filter((item) => item.id !== created.id),
        { ...created, sync_status: 'syncing' },
      ])
      message.success('已接入问答知识源并提交同步')
    } catch (caught) {
      message.error(
        caught instanceof Error && caught.message !== '' ? caught.message : '接入问答知识源失败',
      )
    } finally {
      setSourceBusyId(null)
    }
  }

  async function syncKnowledgeSource(connection: DatabaseConnectionResponse, source: SourceResponse) {
    if (sourceBusyId !== null) return
    setSourceBusyId(connection.id)
    try {
      await triggerSourceSync(source.id)
      setSources((items) =>
        items.map((item) => (item.id === source.id ? { ...item, sync_status: 'syncing' } : item)),
      )
      message.success('已提交同步')
    } catch (caught) {
      message.error(caught instanceof Error && caught.message !== '' ? caught.message : '提交同步失败')
    } finally {
      setSourceBusyId(null)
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
          {statusLabel(row.status)}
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
      title: '问答知识源',
      key: 'knowledge_source',
      render: (_, row) => {
        const source = linkedKnowledgeSource(sources, row.id)
        if (source === undefined) {
          return row.allowed_tables.length === 0 ? <Tag>需配置允许表</Tag> : <Tag>未接入</Tag>
        }
        return (
          <Space size={space.xs}>
            <Tag color={sourceSyncColor(source.sync_status)}>
              {sourceSyncLabel(source.sync_status)}
            </Tag>
            {source.last_sync_at !== null && (
              <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
                {source.last_sync_at}
              </Typography.Text>
            )}
          </Space>
        )
      },
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, row) => {
        const linked = linkedKnowledgeSource(sources, row.id)
        return (
        <Space size={space.xs}>
          <Button type="link" size="small" onClick={() => setSelectedId(row.id)}>
            浏览
          </Button>
          {canManage &&
            (linked === undefined ? (
              <Button
                type="link"
                size="small"
                disabled={row.allowed_tables.length === 0 || sourceBusyId !== null}
                loading={sourceBusyId === row.id}
                title={
                  row.allowed_tables.length === 0
                    ? '请先编辑连接并配置表白名单'
                    : undefined
                }
                onClick={() => void connectKnowledgeSource(row)}
              >
                接入问答
              </Button>
            ) : (
              <Button
                type="link"
                size="small"
                loading={sourceBusyId === row.id}
                onClick={() => void syncKnowledgeSource(row, linked)}
              >
                重新同步
              </Button>
            ))}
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
        )
      },
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <div className="v3-page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
            <Typography.Title level={4} style={{ margin: 0, fontSize: fontSize.section }}>
              数据库连接
            </Typography.Title>
            <Tag color="purple">独立知识源 · 只读</Tag>
          </div>
        </div>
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
        type="info"
        showIcon
        message="数据库连接逻辑"
        description={
          <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            <li>数据库仅做只读权限，不支持 SQLite。</li>
            <li>支持 PostgreSQL、MySQL、ClickHouse 三类主流数据库。</li>
            <li>统一通过连接账号控制访问权限。</li>
            <li>所有数据库连接仅开放只读权限，不做写入能力。</li>
            <li>配置表白名单后可将连接「接入问答」，表数据会按表生成 Markdown 文档并进入检索问答知识源。</li>
          </ul>
        }
      />
            {connections.length === 0 ? (
              <>
                <Alert
                  type="info"
                  showIcon
                  message="如何验证数据库能力"
                  description={
                    <ol style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
                      <li>
                        在部署环境变量中配置 <code>SOURCE_*</code> 引用，例如{' '}
                        <code>SOURCE_ERP_DB=postgres://user:pass@host/db</code>、{' '}
                        <code>SOURCE_CLICKHOUSE=clickhouse://user:pass@host:8123/default</code>。
                      </li>
                      <li>
                        点击「新建连接」，选择驱动并填写 DSN 引用（只填变量名，如{' '}
                        <code>SOURCE_ERP_DB</code>），系统不保存明文连接串。
                      </li>
                      <li>
                        保存后点击「浏览」查看表结构与数据，在 SQL 工作区执行只读查询，例如{' '}
                        <code>SELECT * FROM 表名 LIMIT 20</code>。
                      </li>
                      <li>
                        执行记录会进入历史，常用 SQL 可收藏；连接管理需要管理员权限且受{' '}
                        <code>source.database</code> 插件门控。
                      </li>
                    </ol>
                  }
                  style={{ marginBottom: space.md }}
                />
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
              </>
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
                <SqlWorkspace namespaceId={id} connection={selected} />
              </div>
            )}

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
