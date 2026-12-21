import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Input, Space, Table, Typography } from 'antd'
import type { TableProps } from 'antd'
import type { DatabaseConnectionResponse } from '@corekg/contracts'
import {
  describeDatabaseTable,
  listDatabaseRows,
  listDatabaseSchemaTables,
  type DatabaseColumnInfo,
  type DatabaseRowPage,
} from '@/api/v3/domains/database'
import { HttpError } from '@/api/v3/client'
import { PageState } from '../../../components/PageState'
import { color, fontSize, space } from '../../../design/tokens'

const PAGE_SIZE = 200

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

interface SchemaBrowserProps {
  namespaceId: string
  connection: DatabaseConnectionResponse
}

export function SchemaBrowser({ namespaceId, connection }: SchemaBrowserProps) {
  const [searchDraft, setSearchDraft] = useState('')
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [tables, setTables] = useState<Array<{ name: string }>>([])
  const [truncated, setTruncated] = useState(false)
  const [tablesLoading, setTablesLoading] = useState(true)
  const [tablesError, setTablesError] = useState<string | null>(null)
  const tablesSeq = useRef(0)

  const [activeTable, setActiveTable] = useState<string | null>(null)
  const [columns, setColumns] = useState<DatabaseColumnInfo[] | null>(null)
  const [columnsLoading, setColumnsLoading] = useState(false)
  const [columnsError, setColumnsError] = useState<string | null>(null)
  const [rows, setRows] = useState<DatabaseRowPage | null>(null)
  const [rowsLoading, setRowsLoading] = useState(false)
  const [rowsError, setRowsError] = useState<string | null>(null)
  const columnsSeq = useRef(0)
  const rowsSeq = useRef(0)

  useEffect(() => {
    const seq = (tablesSeq.current += 1)
    setTablesLoading(true)
    setTablesError(null)
    const opts = {
      ...(search === '' ? {} : { search }),
      ...(offset === 0 ? {} : { offset }),
    }
    void listDatabaseSchemaTables(namespaceId, connection.id, opts)
      .then((body) => {
        if (seq !== tablesSeq.current) return
        setTables(body.items)
        setTruncated(body.truncated)
      })
      .catch((caught) => {
        if (seq !== tablesSeq.current) return
        setTables([])
        setTruncated(false)
        setTablesError(errorText(caught, '加载表清单失败'))
      })
      .finally(() => {
        if (seq === tablesSeq.current) setTablesLoading(false)
      })
  }, [connection.id, namespaceId, offset, reload, search])

  function runSearch(value: string) {
    const next = value.trim()
    if (next === search && offset === 0) {
      setReload((count) => count + 1)
      return
    }
    setSearch(next)
    setOffset(0)
  }

  function openTable(table: string) {
    setActiveTable(table)
    setColumns(null)
    setRows(null)
    setColumnsError(null)
    setRowsError(null)
    const nextColumnsSeq = (columnsSeq.current += 1)
    const nextRowsSeq = (rowsSeq.current += 1)
    setColumnsLoading(true)
    setRowsLoading(true)
    void describeDatabaseTable(namespaceId, connection.id, table)
      .then((body) => {
        if (nextColumnsSeq === columnsSeq.current) setColumns(body.items)
      })
      .catch((caught) => {
        if (nextColumnsSeq === columnsSeq.current) {
          setColumnsError(errorText(caught, '加载列信息失败'))
        }
      })
      .finally(() => {
        if (nextColumnsSeq === columnsSeq.current) setColumnsLoading(false)
      })
    void listDatabaseRows(namespaceId, connection.id, table, 0, 50)
      .then((body) => {
        if (nextRowsSeq === rowsSeq.current) setRows(body)
      })
      .catch((caught) => {
        if (nextRowsSeq === rowsSeq.current) {
          setRowsError(errorText(caught, '加载数据失败'))
        }
      })
      .finally(() => {
        if (nextRowsSeq === rowsSeq.current) setRowsLoading(false)
      })
  }

  const tableColumns: NonNullable<TableProps<{ name: string }>['columns']> = [
    { title: '表名', dataIndex: 'name' },
    {
      title: '操作',
      key: 'actions',
      render: (_, row) => (
        <Button type='link' size='small' onClick={() => openTable(row.name)}>
          查看列与数据
        </Button>
      ),
    },
  ]

  const columnColumns: NonNullable<TableProps<DatabaseColumnInfo>['columns']> = [
    { title: '列名', dataIndex: 'name' },
    { title: '类型', dataIndex: 'data_type' },
    { title: '可空', dataIndex: 'nullable', render: (value: boolean) => (value ? '是' : '否') },
    { title: '主键', dataIndex: 'primary_key', render: (value: boolean) => (value ? '是' : '否') },
  ]

  return (
    <Card
      size='small'
      title={`Schema 浏览器：${connection.name}（${connection.schema_name || '默认 Schema'}）`}
      style={{ display: 'flex', flexDirection: 'column', gap: space.md }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
        <Input.Search
          aria-label='搜索表'
          placeholder='搜索表名'
          allowClear
          enterButton='搜索'
          value={searchDraft}
          onChange={(event) => setSearchDraft(event.target.value)}
          onSearch={(value) => runSearch(value)}
          style={{ maxWidth: 480 }}
        />
        {tablesLoading ? (
          <PageState kind='loading' rows={2} />
        ) : tablesError !== null ? (
          <Alert
            type='error'
            showIcon
            message={tablesError}
            action={
              <Button size='small' onClick={() => setReload((count) => count + 1)}>
                重试
              </Button>
            }
          />
        ) : tables.length === 0 ? (
          <PageState
            kind='empty'
            title={search === '' ? '该连接没有可访问的表' : '没有匹配的表，请调整搜索关键词'}
          />
        ) : (
          <>
            <Table<{ name: string }>
              rowKey='name'
              size='small'
              columns={tableColumns}
              dataSource={tables}
              pagination={false}
              scroll={{ x: 'max-content' }}
            />
            <Space wrap>
              <Button
                size='small'
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                上一页
              </Button>
              <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
                从第 {offset + 1} 项开始
              </Typography.Text>
              <Button
                size='small'
                disabled={!truncated}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                下一页
              </Button>
            </Space>
          </>
        )}
      </div>

      {activeTable !== null && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
          <Typography.Text strong>表 {activeTable} 的列</Typography.Text>
          {columnsLoading ? (
            <PageState kind='loading' rows={2} />
          ) : columnsError !== null ? (
            <Alert type='error' showIcon message={columnsError} />
          ) : columns === null || columns.length === 0 ? (
            <Typography.Text style={{ color: color.textTertiary }}>
              没有可显示的列信息
            </Typography.Text>
          ) : (
            <Table<DatabaseColumnInfo>
              rowKey='name'
              size='small'
              columns={columnColumns}
              dataSource={columns}
              pagination={false}
              scroll={{ x: 'max-content' }}
            />
          )}

          <Typography.Text strong>表 {activeTable} 数据预览（前 50 行）</Typography.Text>
          {rowsLoading ? (
            <PageState kind='loading' rows={2} />
          ) : rowsError !== null ? (
            <Alert type='error' showIcon message={rowsError} />
          ) : rows === null ? null : rows.rows.length === 0 ? (
            <Typography.Text style={{ color: color.textTertiary }}>
              表 {activeTable} 没有返回数据
            </Typography.Text>
          ) : (
            <Table<(string | null)[]>
              size='small'
              rowKey={(_, index) => String(index)}
              columns={dynamicColumns(rows.columns)}
              dataSource={rows.rows}
              pagination={false}
              scroll={{ x: 'max-content' }}
            />
          )}
        </div>
      )}
    </Card>
  )
}
