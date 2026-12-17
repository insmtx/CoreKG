import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Select, Space, Table, Typography } from 'antd'
import type { TableProps } from 'antd'
import type {
  DatabaseConnectionResponse,
  DatabaseGrantLevel,
} from '@corekg/contracts'
import {
  listDatabaseApiKeys,
  listDatabaseGrants,
  setApiKeyDatabaseGrant,
  setDefaultDatabaseGrant,
} from '@/api/v3/domains/database'
import { HttpError } from '@/api/v3/client'
import { PageState } from '../../../components/PageState'
import { color, fontSize, space } from '../../../design/tokens'

const LEVEL_LABELS: Record<DatabaseGrantLevel, string> = {
  none: '无',
  read: 'read',
  ask: 'ask',
  write: 'write',
}

interface GrantRow {
  apiKeyId: string
  apiKeyName: string
  level: DatabaseGrantLevel | null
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

interface GrantsPanelProps {
  namespaceId: string
  connections: DatabaseConnectionResponse[]
  canManage: boolean
}

export function GrantsPanel({ namespaceId, connections, canManage }: GrantsPanelProps) {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const activeConnections = connections.filter((item) => item.status === 'active')
  const selected =
    connections.find((item) => item.id === selectedId) ?? activeConnections[0] ?? connections[0]
  const selectedConnectionId = selected?.id

  const [defaultLevel, setDefaultLevel] = useState<DatabaseGrantLevel>('none')
  const [overrides, setOverrides] = useState<Array<{
    api_key_id: string
    api_key_name: string
    level: DatabaseGrantLevel
  }>>([])
  const [apiKeys, setApiKeys] = useState<Array<{ id: string; name: string }>>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionResult, setActionResult] = useState<string | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    if (selectedConnectionId === undefined) {
      setDefaultLevel('none')
      setOverrides([])
      setApiKeys([])
      setLoading(false)
      return
    }
    const current = (seq.current += 1)
    setLoading(true)
    setLoadError(null)
    void Promise.all([
      listDatabaseGrants(namespaceId, selectedConnectionId),
      listDatabaseApiKeys(),
    ])
      .then(([grantBody, keyBody]) => {
        if (current !== seq.current) return
        setDefaultLevel(grantBody.default_level)
        setOverrides(grantBody.overrides)
        setApiKeys(keyBody.items)
      })
      .catch((caught) => {
        if (current !== seq.current) return
        setLoadError(errorText(caught, '加载授权配置失败'))
      })
      .finally(() => {
        if (current === seq.current) setLoading(false)
      })
  }, [namespaceId, reload, selectedConnectionId])

  const rows: GrantRow[] = (() => {
    if (selected === undefined) return []
    const byId = new Map<string, GrantRow>()
    for (const key of apiKeys) {
      byId.set(key.id, { apiKeyId: key.id, apiKeyName: key.name, level: null })
    }
    for (const override of overrides) {
      byId.set(override.api_key_id, {
        apiKeyId: override.api_key_id,
        apiKeyName: override.api_key_name,
        level: override.level,
      })
    }
    return Array.from(byId.values())
  })()

  async function changeDefault(level: DatabaseGrantLevel) {
    if (selected === undefined || saving) return
    setSaving(true)
    setActionError(null)
    setActionResult(null)
    try {
      await setDefaultDatabaseGrant(namespaceId, selected.id, level)
      setActionResult(`连接 ${selected.name} 的默认授权已设为 ${LEVEL_LABELS[level]}`)
      setReload((count) => count + 1)
    } catch (caught) {
      setActionError(errorText(caught, '设置默认授权失败'))
    } finally {
      setSaving(false)
    }
  }

  async function changeOverride(row: GrantRow, value: string) {
    if (selected === undefined || saving) return
    const level = value === 'inherit' ? null : (value as DatabaseGrantLevel)
    setSaving(true)
    setActionError(null)
    setActionResult(null)
    try {
      await setApiKeyDatabaseGrant(namespaceId, selected.id, row.apiKeyId, { level })
      setActionResult(
        level === null
          ? `已清除 API Key ${row.apiKeyName} 的覆盖授权`
          : `API Key ${row.apiKeyName} 的授权已设为 ${LEVEL_LABELS[level]}`,
      )
      setReload((count) => count + 1)
    } catch (caught) {
      setActionError(errorText(caught, '设置 API Key 授权失败'))
    } finally {
      setSaving(false)
    }
  }

  const columns: NonNullable<TableProps<GrantRow>['columns']> = [
    {
      title: 'API Key',
      key: 'api_key',
      render: (_, row) => `${row.apiKeyName} (#${row.apiKeyId})`,
    },
    {
      title: '当前覆盖级别',
      key: 'level',
      render: (_, row) => (
        <Select
          aria-label={`API Key 覆盖级别：${row.apiKeyName}`}
          style={{ minWidth: 170 }}
          disabled={!canManage || saving}
          value={row.level ?? 'inherit'}
          options={[
            { value: 'inherit', label: '继承默认' },
            { value: 'read', label: 'read' },
            { value: 'ask', label: 'ask' },
            { value: 'write', label: 'write' },
            { value: 'none', label: 'none' },
          ]}
          onChange={(value: string) => void changeOverride(row, value)}
        />
      ),
    },
  ]

  return (
    <Card size='small' title='连接授权管理'>
      <Space direction='vertical' size={space.md} style={{ width: '100%' }}>
        <Alert
          type='info'
          showIcon
          message='API Key 仍需 Namespace 读权限才生效；覆盖授权只影响当前连接。'
        />
        {connections.length === 0 ? (
          <PageState kind='empty' title='还没有数据库连接，先创建连接后再配置授权' />
        ) : (
          <>
            <Space wrap>
              <Typography.Text>连接</Typography.Text>
              <Select
                aria-label='授权连接'
                style={{ minWidth: 220 }}
                value={selected?.id}
                disabled={saving}
                options={connections.map((connection) => ({
                  value: connection.id,
                  label: connection.name,
                }))}
                onChange={(value: string) => setSelectedId(value)}
              />
              <Typography.Text>默认级别</Typography.Text>
              <Select
                aria-label='默认授权级别'
                style={{ minWidth: 140 }}
                value={defaultLevel}
                loading={loading}
                disabled={!canManage || saving || selected === undefined}
                options={(['none', 'read', 'ask', 'write'] as DatabaseGrantLevel[]).map(
                  (level) => ({ value: level, label: LEVEL_LABELS[level] }),
                )}
                onChange={(value: DatabaseGrantLevel) => void changeDefault(value)}
              />
            </Space>
            {!canManage && (
              <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
                仅命名空间管理员可在插件启用后修改授权。
              </Typography.Text>
            )}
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
            ) : (
              <Table<GrantRow>
                rowKey='apiKeyId'
                size='small'
                columns={columns}
                dataSource={rows}
                pagination={false}
                locale={{ emptyText: '还没有可配置的 API Key' }}
              />
            )}
          </>
        )}
      </Space>
    </Card>
  )
}
