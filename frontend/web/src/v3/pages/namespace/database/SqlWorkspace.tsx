import { useEffect, useRef, useState } from 'react'
import { Alert, App, Button, Card, Input, Space, Table, Tag, Typography } from 'antd'
import type { TableProps } from 'antd'
import type { DatabaseConnectionResponse } from '@corekg/contracts'
import {
  executeDatabase,
  getDatabaseRecordResult,
  listDatabaseHistory,
  listDatabaseSavedQueries,
  queryDatabase,
  removeDatabaseSavedQuery,
  saveDatabaseQuery,
  type DatabaseHistoryRecord,
  type DatabaseQueryResponse,
  type DatabaseRecordResult,
  type DatabaseSavedQuery,
} from '@/api/v3/domains/database'
import { HttpError } from '@/api/v3/client'
import { PageState } from '../../../components/PageState'
import { color, fontSize, space } from '../../../design/tokens'

function errorText(caught: unknown, fallback: string): string {
  if (
    caught instanceof HttpError &&
    (caught.code === 'plugin_disabled' || caught.message.includes('plugin_disabled'))
  ) {
    return '数据库插件已停用（plugin_disabled），请先在“能力与插件”中启用。'
  }
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

function valueCell(value: string | null): string | JSX.Element {
  if (value === null) {
    return (
      <span style={{ fontStyle: 'italic', color: color.textTertiary }} title='NULL'>
        NULL
      </span>
    )
  }
  if (value === '') {
    return (
      <span style={{ fontStyle: 'italic', color: color.textTertiary }} title='空字符串'>
        ""
      </span>
    )
  }
  return value
}

function dynamicColumns(columns: string[]): NonNullable<TableProps<(string | null)[]>['columns']> {
  return columns.map((title, index) => ({
    title,
    dataIndex: index,
    render: (value: string | null) => valueCell(value),
  }))
}

function parseParams(text: string): { params?: unknown[]; error?: string } {
  if (text.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) {
      return { error: '参数必须是 JSON 数组，例如 [1, "abc"]' }
    }
    return { params: parsed }
  } catch {
    return { error: '参数 JSON 格式不正确，请检查后重试，例如 [1, "abc"]' }
  }
}

function csvCell(value: string | null): string {
  const text = value ?? ''
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function resultCsv(columns: string[], rows: (string | null)[][]): string {
  return [
    columns.map((column) => csvCell(column)).join(','),
    ...rows.map((row) => row.map((cell) => csvCell(cell)).join(',')),
  ].join('\n')
}

export function exportResultCsv(columns: string[], rows: (string | null)[][]): void {
  if (typeof URL.createObjectURL !== 'function') return
  const blob = new Blob([`\uFEFF${resultCsv(columns, rows)}`], {
    type: 'text/csv;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'query-result.csv'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

interface SqlWorkspaceProps {
  namespaceId: string
  connection: DatabaseConnectionResponse
  canWrite: boolean
}

export function SqlWorkspace({ namespaceId, connection, canWrite }: SqlWorkspaceProps) {
  const { message, modal } = App.useApp()
  const [sql, setSql] = useState('')
  const [paramsText, setParamsText] = useState('')
  const [paramError, setParamError] = useState<string | null>(null)
  const [querying, setQuerying] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [result, setResult] = useState<DatabaseQueryResponse | null>(null)
  const querySeq = useRef(0)

  const [history, setHistory] = useState<DatabaseHistoryRecord[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyReload, setHistoryReload] = useState(0)
  const historySeq = useRef(0)

  const [snapshot, setSnapshot] = useState<{
    recordId: string
    data: DatabaseRecordResult
  } | null>(null)
  const [snapshotError, setSnapshotError] = useState<string | null>(null)
  const snapshotSeq = useRef(0)

  const [saved, setSaved] = useState<DatabaseSavedQuery[]>([])
  const [savedError, setSavedError] = useState<string | null>(null)
  const [savingSaved, setSavingSaved] = useState(false)
  const [removingSavedId, setRemovingSavedId] = useState<string | null>(null)

  useEffect(() => {
    const seq = (historySeq.current += 1)
    setHistoryLoading(true)
    setHistoryError(null)
    void listDatabaseHistory(namespaceId, connection.id, 100)
      .then((body) => {
        if (seq !== historySeq.current) return
        setHistory(body.items)
      })
      .catch((caught) => {
        if (seq !== historySeq.current) return
        setHistory([])
        setHistoryError(errorText(caught, '加载历史记录失败'))
      })
      .finally(() => {
        if (seq === historySeq.current) setHistoryLoading(false)
      })
  }, [connection.id, historyReload, namespaceId])

  useEffect(() => {
    let cancelled = false
    setSavedError(null)
    void listDatabaseSavedQueries(namespaceId, connection.id)
      .then((body) => {
        if (!cancelled) setSaved(body.items)
      })
      .catch((caught) => {
        if (!cancelled) {
          setSaved([])
          setSavedError(errorText(caught, '加载收藏 SQL 失败'))
        }
      })
    return () => {
      cancelled = true
    }
  }, [connection.id, namespaceId])

  async function runQuery() {
    const statement = sql.trim()
    if (statement === '' || querying || executing) return
    const parsed = parseParams(paramsText)
    if (parsed.error !== undefined) {
      setParamError(parsed.error)
      return
    }
    setParamError(null)
    setQuerying(true)
    setQueryError(null)
    const seq = (querySeq.current += 1)
    try {
      const body = await queryDatabase(namespaceId, connection.id, {
        sql: statement,
        ...(parsed.params === undefined ? {} : { params: parsed.params }),
      })
      if (seq === querySeq.current) {
        setResult(body)
        setSnapshot(null)
        setSnapshotError(null)
        setHistoryReload((count) => count + 1)
      }
    } catch (caught) {
      if (seq === querySeq.current) {
        setResult(null)
        setQueryError(errorText(caught, '查询失败，请检查 SQL 后重试'))
      }
    } finally {
      if (seq === querySeq.current) setQuerying(false)
    }
  }

  async function runExecute(
    statement: string,
    params: unknown[] | undefined,
  ): Promise<void> {
    setExecuting(true)
    setQueryError(null)
    const seq = (querySeq.current += 1)
    try {
      const body = await executeDatabase(namespaceId, connection.id, {
        sql: statement,
        ...(params === undefined ? {} : { params }),
      })
      if (seq === querySeq.current) {
        setResult(body)
        setSnapshot(null)
        setSnapshotError(null)
        setHistoryReload((count) => count + 1)
        message.success('写入执行完成')
      }
    } catch (caught) {
      if (seq === querySeq.current) {
        setResult(null)
        setQueryError(errorText(caught, '写入执行失败，请检查 SQL 与权限后重试'))
      }
    } finally {
      if (seq === querySeq.current) setExecuting(false)
    }
  }

  function confirmExecute() {
    const statement = sql.trim()
    if (statement === '' || querying || executing) return
    const parsed = parseParams(paramsText)
    if (parsed.error !== undefined) {
      setParamError(parsed.error)
      return
    }
    setParamError(null)
    modal.confirm({
      title: '确认执行写入语句？',
      content: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
          <Typography.Text>
            写入语句会直接修改数据库，请确认影响范围；生产环境建议使用最小权限账号，并避免误改超出预期的数据。
          </Typography.Text>
          <Typography.Text code style={{ whiteSpace: 'pre-wrap' }}>
            {statement}
          </Typography.Text>
        </div>
      ),
      okText: '确认执行写入',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => runExecute(statement, parsed.params),
    })
  }

  async function openSnapshot(record: DatabaseHistoryRecord) {
    const seq = (snapshotSeq.current += 1)
    setSnapshotError(null)
    try {
      const data = await getDatabaseRecordResult(namespaceId, record.id)
      if (seq === snapshotSeq.current) setSnapshot({ recordId: record.id, data })
    } catch (caught) {
      if (seq === snapshotSeq.current) {
        setSnapshot(null)
        setSnapshotError(errorText(caught, '加载历史快照失败'))
      }
    }
  }

  async function saveCurrentSql() {
    const statement = sql.trim()
    if (statement === '' || savingSaved) return
    setSavingSaved(true)
    setSavedError(null)
    try {
      const created = await saveDatabaseQuery(namespaceId, connection.id, statement)
      setSaved((items) => [created, ...items.filter((item) => item.id !== created.id)])
      message.success('SQL 已收藏')
    } catch (caught) {
      setSavedError(errorText(caught, '收藏 SQL 失败'))
    } finally {
      setSavingSaved(false)
    }
  }

  async function removeSaved(savedId: string) {
    if (removingSavedId !== null) return
    setRemovingSavedId(savedId)
    setSavedError(null)
    try {
      await removeDatabaseSavedQuery(namespaceId, connection.id, savedId)
      setSaved((items) => items.filter((item) => item.id !== savedId))
      message.success('已取消收藏')
    } catch (caught) {
      setSavedError(errorText(caught, '取消收藏失败'))
    } finally {
      setRemovingSavedId(null)
    }
  }

  const historyColumns: NonNullable<TableProps<DatabaseHistoryRecord>['columns']> = [
    {
      title: '调用方',
      key: 'principal',
      render: (_, row) =>
        `${row.principal_kind === 'api_key' ? 'API Key' : '用户'} #${row.principal_id}`,
    },
    { title: '动作', dataIndex: 'action' },
    {
      title: 'SQL',
      key: 'sql',
      render: (_, row) => (
        <Space wrap size={space.xs}>
          <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{row.sql}</span>
          {!row.sql_complete && <Tag>SQL 已截断</Tag>}
          {row.parameterized && <Tag>参数化</Tag>}
        </Space>
      ),
    },
    {
      title: '状态',
      key: 'status',
      render: (_, row) => (
        <Space wrap size={space.xs}>
          <Tag color={row.success ? 'green' : 'red'}>{row.success ? '成功' : '失败'}</Tag>
          {row.error_code !== null && (
            <Typography.Text style={{ color: color.danger, fontSize: fontSize.small }}>
              {row.error_code}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: '结果',
      key: 'result',
      render: (_, row) => (
        <span>
          {row.row_count} 行
          {row.affected_rows === null ? '' : ` / 影响 ${row.affected_rows} 行`} · {row.elapsed_ms} ms
        </span>
      ),
    },
    {
      title: '时间',
      dataIndex: 'created_at',
      render: (value: string) => (
        <span style={{ fontSize: fontSize.small, color: color.textTertiary }}>{value}</span>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, row) =>
        row.has_result ? (
          <Button type='link' size='small' onClick={() => void openSnapshot(row)}>
            打开快照
          </Button>
        ) : (
          <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
            无快照
          </Typography.Text>
        ),
    },
  ]

  const savedColumns: NonNullable<TableProps<DatabaseSavedQuery>['columns']> = [
    {
      title: '收藏的 SQL',
      key: 'sql',
      render: (_, row) => (
        <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{row.sql}</span>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, row) => (
        <Space>
          <Button type='link' size='small' onClick={() => setSql(row.sql)}>
            载入
          </Button>
          <Button
            type='link'
            size='small'
            danger
            loading={removingSavedId === row.id}
            disabled={removingSavedId !== null && removingSavedId !== row.id}
            onClick={() => void removeSaved(row.id)}
          >
            取消收藏
          </Button>
        </Space>
      ),
    },
  ]

  return (
    <Card
      size='small'
      title={`SQL 工作区：${connection.name}`}
      style={{ display: 'flex', flexDirection: 'column', gap: space.md }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
        <Typography.Text strong>SQL（查询或写入语句）</Typography.Text>
        <Input.TextArea
          rows={4}
          value={sql}
          onChange={(event) => setSql(event.target.value)}
          aria-label='只读 SQL 查询'
          placeholder='select id, name from orders limit 10'
          spellCheck={false}
        />
        <Typography.Text style={{ color: color.textSecondary, fontSize: fontSize.small }}>
          参数（JSON 数组，留空表示无参数；按占位符顺序传值）
        </Typography.Text>
        <Input
          value={paramsText}
          onChange={(event) => setParamsText(event.target.value)}
          aria-label='SQL 参数（JSON 数组）'
          placeholder='JSON 数组，例如 [1, "abc"]'
        />
        {paramError !== null && <Alert type='error' showIcon message={paramError} />}
        <Space wrap>
          <Button
            type='primary'
            disabled={sql.trim() === '' || querying || executing}
            loading={querying}
            onClick={() => void runQuery()}
          >
            执行查询
          </Button>
          {canWrite && (
            <Button
              danger
              disabled={sql.trim() === '' || querying || executing}
              loading={executing}
              onClick={confirmExecute}
            >
              执行写入
            </Button>
          )}
          <Button
            disabled={sql.trim() === '' || savingSaved}
            loading={savingSaved}
            onClick={() => void saveCurrentSql()}
          >
            收藏 SQL
          </Button>
        </Space>
        {queryError !== null && <Alert type='error' showIcon message={queryError} />}
        {result !== null && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
            <Space wrap>
              <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
                {result.row_count} 行 · 耗时 {result.elapsed_ms} ms
                {result.affected === undefined ? '' : ` · 影响 ${result.affected} 行`}
              </Typography.Text>
              {result.columns.length > 0 && (
                <Button
                  size='small'
                  onClick={() => exportResultCsv(result.columns, result.rows)}
                >
                  导出 CSV
                </Button>
              )}
            </Space>
            {result.truncated && <Alert type='warning' showIcon message='结果已截断' />}
            {result.columns.length > 0 ? (
              <Table<(string | null)[]>
                size='small'
                rowKey={(_, index) => String(index)}
                columns={dynamicColumns(result.columns)}
                dataSource={result.rows}
                pagination={false}
                scroll={{ x: 'max-content' }}
              />
            ) : (
              <Typography.Text>写入执行完成，影响 {result.affected ?? 0} 行</Typography.Text>
            )}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
        <Typography.Text strong>历史记录（最近 100 条）</Typography.Text>
        {historyLoading ? (
          <PageState kind='loading' rows={2} />
        ) : historyError !== null ? (
          <Alert
            type='error'
            showIcon
            message={historyError}
            action={
              <Button size='small' onClick={() => setHistoryReload((count) => count + 1)}>
                重试
              </Button>
            }
          />
        ) : history.length === 0 ? (
          <Typography.Text style={{ color: color.textTertiary }}>
            还没有执行记录
          </Typography.Text>
        ) : (
          <Table<DatabaseHistoryRecord>
            rowKey='id'
            size='small'
            columns={historyColumns}
            dataSource={history}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
        )}
        {snapshotError !== null && <Alert type='error' showIcon message={snapshotError} />}
        {snapshot !== null && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
            <Typography.Text strong>历史结果快照（{snapshot.recordId}）</Typography.Text>
            <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
              {snapshot.data.row_count} 行 · 耗时 {snapshot.data.elapsed_ms} ms
            </Typography.Text>
            {snapshot.data.truncated && (
              <Alert type='warning' showIcon message='快照结果已截断' />
            )}
            <Table<(string | null)[]>
              size='small'
              rowKey={(_, index) => String(index)}
              columns={dynamicColumns(snapshot.data.columns)}
              dataSource={snapshot.data.rows}
              pagination={false}
              scroll={{ x: 'max-content' }}
            />
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
        <Typography.Text strong>收藏 SQL</Typography.Text>
        {savedError !== null && <Alert type='error' showIcon message={savedError} />}
        {saved.length === 0 ? (
          <Typography.Text style={{ color: color.textTertiary }}>
            还没有收藏的 SQL，可在上方编辑语句后点击“收藏 SQL”。
          </Typography.Text>
        ) : (
          <Table<DatabaseSavedQuery>
            rowKey='id'
            size='small'
            columns={savedColumns}
            dataSource={saved}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
        )}
      </div>
    </Card>
  )
}
