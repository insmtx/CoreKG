import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Select, Space, Table, Tag, Typography } from 'antd'
import type { TableProps } from 'antd'
import type { DatabaseConnectionResponse } from '@corekg/contracts'
import {
  listDatabaseRequests,
  resolveDatabaseRequest,
  type DatabaseRequest,
} from '@/api/v3/domains/database'
import { HttpError } from '@/api/v3/client'
import { PageState } from '../../../components/PageState'
import { color, fontSize, space } from '../../../design/tokens'
import { statusLabel } from '../../../status'

const KIND_LABELS: Record<DatabaseRequest['request_kind'], string> = {
  access: '申请授权',
  execute: '申请写入',
}

const ACTION_LABELS: Record<string, string> = {
  query: '查询',
  execute: '执行',
}

const DECISION_LABELS: Record<'deny' | 'once' | 'read', string> = {
  deny: '拒绝',
  once: '仅此次执行',
  read: '授予只读',
}

function errorText(caught: unknown, fallback: string): string {
  if (
    caught instanceof HttpError &&
    (caught.code === 'plugin_disabled' || caught.message.includes('plugin_disabled'))
  ) {
    return '数据库插件已停用（plugin_disabled），请先在“能力与插件”中启用。'
  }
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

interface RequestsPanelProps {
  namespaceId: string
  connections: DatabaseConnectionResponse[]
  canManage: boolean
}

export function RequestsPanel({ namespaceId, connections, canManage }: RequestsPanelProps) {
  const [requests, setRequests] = useState<DatabaseRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [selectedConnections, setSelectedConnections] = useState<Record<string, string>>({})
  const [resolvingId, setResolvingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionResult, setActionResult] = useState<string | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    const current = (seq.current += 1)
    setLoading(true)
    setLoadError(null)
    void listDatabaseRequests(namespaceId)
      .then((body) => {
        if (current !== seq.current) return
        setRequests(body.items)
      })
      .catch((caught) => {
        if (current !== seq.current) return
        setRequests([])
        setLoadError(errorText(caught, '加载审批请求失败'))
      })
      .finally(() => {
        if (current === seq.current) setLoading(false)
      })
  }, [namespaceId, reload])

  const activeConnections = connections.filter((item) => item.status === 'active')

  async function resolve(request: DatabaseRequest, decision: 'deny' | 'once' | 'read') {
    if (resolvingId !== null) return
    const connectionId = selectedConnections[request.id]
    if (decision !== 'deny' && request.request_kind === 'access' && connectionId === undefined) {
      setActionError('请先选择要授予只读或此次执行使用的连接')
      return
    }
    setResolvingId(request.id)
    setActionError(null)
    setActionResult(null)
    try {
      await resolveDatabaseRequest(namespaceId, request.id, {
        decision,
        ...(decision !== 'deny' && connectionId !== undefined
          ? { connection_id: connectionId }
          : {}),
      })
      setActionResult(`请求 ${request.id} 已处理（${DECISION_LABELS[decision]}）`)
      setReload((count) => count + 1)
    } catch (caught) {
      setActionError(errorText(caught, '处理审批请求失败'))
    } finally {
      setResolvingId(null)
    }
  }

  const columns: NonNullable<TableProps<DatabaseRequest>['columns']> = [
    {
      title: '请求',
      key: 'request',
      render: (_, row) => (
        <Space direction='vertical' size={space.xs}>
          <Space wrap size={space.xs}>
            <Tag>{KIND_LABELS[row.request_kind]}</Tag>
            {row.action !== null && row.action !== undefined && (
              <Tag>{ACTION_LABELS[row.action] ?? row.action}</Tag>
            )}
            <Typography.Text copyable style={{ fontSize: fontSize.small, color: color.textTertiary }}>
              {row.id}
            </Typography.Text>
          </Space>
          <span style={{ color: color.textTertiary, fontSize: fontSize.small }}>
            过期：{row.expires_at}
          </span>
        </Space>
      ),
    },
    {
      title: 'API Key',
      key: 'api_key',
      render: (_, row) => `${row.api_key.name} (#${row.api_key.id})`,
    },
    {
      title: '连接',
      key: 'connection',
      render: (_, row) =>
        row.connection === null ? (
          <span style={{ color: color.textTertiary }}>未指定</span>
        ) : (
          `${row.connection.name} (#${row.connection.id})`
        ),
    },
    {
      title: '申请详情',
      key: 'detail',
      render: (_, row) => (
        <Space direction='vertical' size={space.xs} style={{ maxWidth: 440 }}>
          <Typography.Text style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {row.reason}
          </Typography.Text>
          {row.sql !== '' && (
            <Typography.Text
              code
              style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: fontSize.small }}
            >
              {row.sql}
            </Typography.Text>
          )}
          {row.params_text !== '' && (
            <span style={{ color: color.textSecondary, fontSize: fontSize.small }}>
              参数：{row.params_text}
            </span>
          )}
        </Space>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      render: (status: string) => <Tag color='orange'>{statusLabel(status)}</Tag>,
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, row) => {
        if (!canManage) {
          return (
            <span style={{ color: color.textTertiary, fontSize: fontSize.small }}>
              无处理权限
            </span>
          )
        }
        const needsConnection = row.request_kind === 'access'
        const selectedConnection = selectedConnections[row.id]
        const busy = resolvingId !== null
        const connectionMissing = needsConnection && selectedConnection === undefined
        return (
          <Space direction='vertical' size={space.xs}>
            {needsConnection && (
              <Select
                aria-label={`选择连接：${row.id}`}
                placeholder='选择连接'
                style={{ minWidth: 180 }}
                value={selectedConnection}
                disabled={busy}
                options={activeConnections.map((connection) => ({
                  value: connection.id,
                  label: connection.name,
                }))}
                onChange={(value: string) =>
                  setSelectedConnections((current) => ({ ...current, [row.id]: value }))
                }
              />
            )}
            <Space wrap size={space.xs}>
              <Button
                size='small'
                disabled={busy}
                loading={resolvingId === row.id}
                onClick={() => void resolve(row, 'deny')}
              >
                拒绝
              </Button>
              {row.request_kind === 'execute' ||
              (row.request_kind === 'access' && row.sql.trim() !== '') ? (
                <Button
                  size='small'
                  disabled={busy || connectionMissing}
                  onClick={() => void resolve(row, 'once')}
                >
                  仅此次执行
                </Button>
              ) : null}
              {row.request_kind === 'access' ? (
                <Button
                  size='small'
                  type='primary'
                  disabled={busy || connectionMissing}
                  onClick={() => void resolve(row, 'read')}
                >
                  授予只读
                </Button>
              ) : null}
            </Space>
          </Space>
        )
      },
    },
  ]

  return (
    <Card
      size='small'
      title='待处理审批请求'
      extra={
        <Button size='small' loading={loading} onClick={() => setReload((count) => count + 1)}>
          刷新
        </Button>
      }
    >
      <Space direction='vertical' size={space.md} style={{ width: '100%' }}>
        <Alert
          type='info'
          showIcon
          message='这里是 API Key 智能体发起的数据库访问/写入申请'
          description='普通用户在“连接管理”和 SQL 工作区直接查询，不会产生审批请求；只有通过 API Key 调用 Agent 数据库工具且授权级别为 ask 时，申请才会出现在这里，由管理员选择拒绝、仅此次执行或授予只读。'
        />
        {actionError !== null && <Alert type='error' showIcon message={actionError} />}
        {actionResult !== null && <Alert type='success' showIcon message={actionResult} />}
        {loading ? (
          <PageState kind='loading' rows={2} />
        ) : loadError !== null ? (
          <Alert
            type='error'
            showIcon
            message={loadError}
            action={
              <Button size='small' onClick={() => setReload((count) => count + 1)}>
                重试
              </Button>
            }
          />
        ) : requests.length === 0 ? (
          <PageState kind='empty' title='没有待处理的审批请求' />
        ) : (
          <Table<DatabaseRequest>
            rowKey='id'
            size='small'
            columns={columns}
            dataSource={requests}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
        )}
      </Space>
    </Card>
  )
}
