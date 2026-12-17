import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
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
import type { DatabaseConnectionResponse } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { HttpError } from '@/api/v3/client'
import {
  createDatabaseConnection,
  deleteDatabaseConnection,
  listDatabaseConnections,
  listDatabaseRows,
  listDatabaseTables,
  queryDatabase,
  testDatabaseConnection,
  updateDatabaseConnection,
  type DatabaseQueryResponse,
  type DatabaseTableRequest,
  type DatabaseTableSummary,
} from '@/api/v3/domains/database'
import { PageState } from '../../components/PageState'
import { color, fontSize, space } from '../../design/tokens'
import { useNamespacePlugin, useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'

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

/** 编辑表清单的 JSON 文本；解析失败抛出可读错误。 */
function parseTablesJson(text: string): DatabaseTableRequest[] {
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('表清单必须是非空 JSON 数组')
  }
  return parsed.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error('表清单每一项必须是对象')
    }
    const table = item as Record<string, unknown>
    const columns = Array.isArray(table.columns) ? (table.columns as unknown[]) : undefined
    if (
      typeof table.name !== 'string' ||
      table.name === '' ||
      typeof table.primary_key !== 'string' ||
      table.primary_key === '' ||
      columns === undefined ||
      !columns.every((column) => typeof column === 'string')
    ) {
      throw new Error('每张表需要 name、primary_key 与字符串数组 columns')
    }
    const names = columns as string[]
    return typeof table.where === 'string' && table.where !== ''
      ? { name: table.name, primary_key: table.primary_key, columns: names, where: table.where }
      : { name: table.name, primary_key: table.primary_key, columns: names }
  })
}

interface ConnectionFormValues {
  name: string
  driver: 'postgres' | 'mysql'
  dsn_ref: string
  schema_name: string
  tables_json: string
}

/** 字符串二维数组结果转 antd 表格列（按列索引取值）。 */
function dynamicColumns(columns: string[]): NonNullable<TableProps<string[]>['columns']> {
  return columns.map((title, index) => ({ title, dataIndex: index }))
}

interface ConnectionModalProps {
  open: boolean
  editing: DatabaseConnectionResponse | null
  saving: boolean
  onCancel: () => void
  onSubmit: (values: ConnectionFormValues) => Promise<void>
}

function ConnectionModal({ open, editing, saving, onCancel, onSubmit }: ConnectionModalProps) {
  const [form] = Form.useForm<ConnectionFormValues>()

  useEffect(() => {
    if (!open) return
    form.setFieldsValue(
      editing !== null
        ? {
            name: editing.name,
            driver: editing.driver,
            dsn_ref: editing.dsn_ref,
            schema_name: editing.schema_name,
            tables_json: JSON.stringify(editing.allowed_tables, null, 2),
          }
        : { name: '', driver: 'postgres', dsn_ref: '', schema_name: '', tables_json: '' },
    )
  }, [editing, form, open])

  return (
    <Modal
      title={editing !== null ? '编辑数据库连接' : '新建数据库连接'}
      open={open}
      onCancel={onCancel}
      onOk={() => void form.submit()}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        style={{ marginTop: space.lg }}
        onFinish={(values) => void onSubmit(values)}
      >
        <Form.Item
          name="name"
          label="名称"
          rules={[{ required: true, message: '请输入连接名称' }]}
        >
          <Input aria-label="连接名称" maxLength={128} placeholder="例如：erp" />
        </Form.Item>
        <Form.Item
          name="driver"
          label="驱动"
          rules={[{ required: true, message: '请选择驱动' }]}
          extra={editing !== null ? '驱动创建后不可修改' : undefined}
        >
          <Select
            aria-label="驱动"
            disabled={editing !== null}
            options={[
              { value: 'postgres', label: 'PostgreSQL' },
              { value: 'mysql', label: 'MySQL' },
            ]}
          />
        </Form.Item>
        <Form.Item
          name="dsn_ref"
          label="DSN 引用"
          rules={[
            { required: true, message: '请输入 DSN 引用' },
            {
              pattern: /^SOURCE_[A-Z0-9_]+$/,
              message: '引用需形如 SOURCE_ERP（环境变量名，不填写连接串本身）',
            },
          ]}
        >
          <Input aria-label="DSN 引用" placeholder="SOURCE_ERP" />
        </Form.Item>
        <Form.Item
          name="schema_name"
          label="Schema"
          rules={[{ required: true, message: '请输入 Schema 名称' }]}
        >
          <Input aria-label="Schema 名称" maxLength={128} placeholder="public" />
        </Form.Item>
        <Form.Item
          name="tables_json"
          label="表清单（JSON）"
          extra='示例：[{"name":"orders","primary_key":"id","columns":["id","name"],"where":"tenant_id = 3"}]'
          rules={[
            { required: true, message: '请填写允许访问的表清单' },
            {
              validator: (_, value: string) => {
                if (value === undefined || value === '') {
                  return Promise.resolve()
                }
                try {
                  parseTablesJson(value)
                  return Promise.resolve()
                } catch (caught) {
                  return Promise.reject(
                    caught instanceof Error ? caught : new Error('表清单格式不正确'),
                  )
                }
              },
            },
          ]}
        >
          <Input.TextArea aria-label="表清单 JSON" rows={6} spellCheck={false} />
        </Form.Item>
      </Form>
    </Modal>
  )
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

  const [selected, setSelected] = useState<DatabaseConnectionResponse | null>(null)
  const [tables, setTables] = useState<DatabaseTableSummary[]>([])
  const [tablesLoading, setTablesLoading] = useState(false)
  const [tablesError, setTablesError] = useState<string | null>(null)
  const [activeTable, setActiveTable] = useState<string | null>(null)
  const [rows, setRows] = useState<{ columns: string[]; rows: string[][] } | null>(null)
  const [rowsLoading, setRowsLoading] = useState(false)
  const browserSeq = useRef(0)
  const rowsSeq = useRef(0)

  const [sql, setSql] = useState('')
  const [querying, setQuerying] = useState(false)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [result, setResult] = useState<DatabaseQueryResponse | null>(null)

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

  const closeBrowser = useCallback(() => {
    browserSeq.current += 1
    rowsSeq.current += 1
    setSelected(null)
    setTables([])
    setActiveTable(null)
    setRows(null)
    setTablesLoading(false)
    setTablesError(null)
    setSql('')
    setQuerying(false)
    setResult(null)
    setQueryError(null)
  }, [])

  useEffect(() => {
    if (selected === null) return
    if (!connections.some((item) => item.id === selected.id)) closeBrowser()
  }, [closeBrowser, connections, selected])

  async function browse(connection: DatabaseConnectionResponse) {
    const seq = (browserSeq.current += 1)
    rowsSeq.current += 1
    setSelected(connection)
    setTables([])
    setActiveTable(null)
    setRows(null)
    setSql('')
    setQuerying(false)
    setResult(null)
    setQueryError(null)
    setTablesLoading(true)
    setTablesError(null)
    try {
      const body = await listDatabaseTables(id, connection.id)
      if (seq === browserSeq.current) setTables(body.items)
    } catch (caught) {
      if (seq === browserSeq.current) {
        setTablesError(caught instanceof Error ? caught.message : '加载表清单失败')
      }
    } finally {
      if (seq === browserSeq.current) setTablesLoading(false)
    }
  }

  async function openTable(table: string) {
    const connection = selected
    if (connection === null) return
    const seq = (rowsSeq.current += 1)
    setActiveTable(table)
    setRows(null)
    setRowsLoading(true)
    try {
      const body = await listDatabaseRows(id, connection.id, table, 0, 50)
      if (seq === rowsSeq.current) setRows({ columns: body.columns, rows: body.rows })
    } catch (caught) {
      if (seq === rowsSeq.current) {
        message.error(caught instanceof Error ? caught.message : '加载数据失败')
        setActiveTable(null)
      }
    } finally {
      if (seq === rowsSeq.current) setRowsLoading(false)
    }
  }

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

  async function runQuery() {
    const connection = selected
    const statement = sql.trim()
    if (connection === null || statement === '' || querying) return
    const seq = browserSeq.current
    setQuerying(true)
    setQueryError(null)
    try {
      const body = await queryDatabase(id, connection.id, { sql: statement })
      if (seq === browserSeq.current) setResult(body)
    } catch (caught) {
      if (seq === browserSeq.current) {
        setResult(null)
        setQueryError(caught instanceof Error ? caught.message : '查询失败，请检查 SQL 后重试')
      }
    } finally {
      if (seq === browserSeq.current) setQuerying(false)
    }
  }

  async function submitModal(values: ConnectionFormValues) {
    if (saving) return
    let allowedTables: DatabaseTableRequest[]
    try {
      allowedTables = parseTablesJson(values.tables_json)
    } catch {
      return
    }
    setSaving(true)
    try {
      if (editing !== null) {
        await updateDatabaseConnection(id, editing.id, {
          name: values.name.trim(),
          dsn_ref: values.dsn_ref.trim(),
          schema_name: values.schema_name.trim(),
          allowed_tables: allowedTables,
        })
        message.success('数据库连接已更新')
      } else {
        await createDatabaseConnection(id, {
          name: values.name.trim(),
          driver: values.driver,
          dsn_ref: values.dsn_ref.trim(),
          schema_name: values.schema_name.trim(),
          allowed_tables: allowedTables,
        })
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
      title: '操作',
      key: 'actions',
      render: (_, row) => (
        <Space size={space.xs}>
          <Button type="link" size="small" onClick={() => void browse(row)}>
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

  const tableColumns: NonNullable<TableProps<DatabaseTableSummary>['columns']> = [
    { title: '表名', dataIndex: 'name' },
    { title: '主键', dataIndex: 'primary_key' },
    {
      title: '列',
      dataIndex: 'columns',
      render: (columns: string[]) => columns.join(', '),
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, row) => (
        <Button type="link" size="small" onClick={() => void openTable(row.name)}>
          查看
        </Button>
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
      {connections.length === 0 ? (
        <PageState
          kind="empty"
          title={canManage ? '还没有数据库连接，先新建一个' : '该命名空间还没有数据库连接'}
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
        <Card
          size="small"
          title={`浏览：${selected.name}（${selected.schema_name}）`}
          extra={
            <Button size="small" onClick={closeBrowser}>
              关闭浏览
            </Button>
          }
          style={{ display: 'flex', flexDirection: 'column', gap: space.md }}
        >
          {tablesLoading ? (
            <PageState kind="loading" rows={2} />
          ) : tablesError !== null ? (
            <Alert type="error" showIcon message={tablesError} />
          ) : tables.length === 0 ? (
            <Typography.Text style={{ color: color.textTertiary }}>
              该连接没有配置允许访问的表
            </Typography.Text>
          ) : (
            <Table<DatabaseTableSummary>
              rowKey="name"
              size="small"
              columns={tableColumns}
              dataSource={tables}
              pagination={false}
            />
          )}

          {activeTable !== null && (
            rowsLoading ? (
              <PageState kind="loading" rows={2} />
            ) : rows === null ? null : rows.rows.length === 0 ? (
              <Typography.Text style={{ color: color.textTertiary }}>
                表 {activeTable} 没有返回数据
              </Typography.Text>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                <Typography.Text strong>{activeTable} 数据（前 50 行）</Typography.Text>
                <Table<string[]>
                  size="small"
                  rowKey={(_, index) => String(index)}
                  columns={dynamicColumns(rows.columns)}
                  dataSource={rows.rows}
                  pagination={false}
                />
              </div>
            )
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
            <Typography.Text strong>只读 SQL 查询</Typography.Text>
            <Input.TextArea
              rows={3}
              value={sql}
              onChange={(event) => setSql(event.target.value)}
              aria-label="只读 SQL 查询"
              placeholder="select id, name from orders limit 10"
            />
            <Space>
              <Button
                type="primary"
                disabled={sql.trim() === '' || querying}
                loading={querying}
                onClick={() => void runQuery()}
              >
                执行查询
              </Button>
            </Space>
            {queryError !== null && <Alert type="error" showIcon message={queryError} />}
            {result !== null && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
                  {result.row_count} 行 · 耗时 {result.elapsed_ms} ms
                </Typography.Text>
                {result.truncated && <Alert type="warning" showIcon message="结果已截断" />}
                <Table<string[]>
                  size="small"
                  rowKey={(_, index) => String(index)}
                  columns={dynamicColumns(result.columns)}
                  dataSource={result.rows}
                  pagination={false}
                />
              </div>
            )}
          </div>
        </Card>
      )}

      <ConnectionModal
        open={modalOpen && canManage}
        editing={editing}
        saving={saving}
        onCancel={() => setModalOpen(false)}
        onSubmit={submitModal}
      />
    </div>
  )
}
