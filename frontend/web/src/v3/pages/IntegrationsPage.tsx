import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, App, Button, Card, Form, Input, Table, Typography } from 'antd'
import type { TableProps } from 'antd'
import { PageState } from '../components/PageState'
import { space } from '../design/tokens'
import { statusLabel } from '../status'
import {
  ApiError,
  classifyLoadFailure,
  listIntegrations,
  setToken,
  upsertIntegration,
  type IntegrationRow,
} from '../api'

const SMTP_FIELDS = [
  ['addr', 'SMTP 地址'],
  ['username', '用户名'],
  ['password', '密码（留空不变）'],
  ['nickname', '发件人名称'],
  ['from', '发件邮箱'],
] as const

const SMS_FIELDS = [
  ['access_key_id', 'AccessKey ID'],
  ['access_key_secret', 'AccessKey Secret（留空不变）'],
  ['region_id', 'Region ID'],
  ['sign_name', '签名'],
  ['template_code', '模板 Code'],
] as const

export function IntegrationsPage() {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [rows, setRows] = useState<IntegrationRow[]>([])
  const [smtp, setSmtp] = useState<Record<string, string>>({})
  const [sms, setSms] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [formErrors, setFormErrors] = useState<Record<string, string | null>>({})
  const [saving, setSaving] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const items = (await listIntegrations()).items
      setRows(items)
      for (const row of items) {
        const values: Record<string, string> = {}
        for (const [key, value] of Object.entries(row.config)) {
          values[key] = typeof value === 'string' ? value : ''
        }
        if (row.kind === 'smtp') {
          setSmtp(values)
        }
        if (row.kind === 'aliyun_sms') {
          setSms(values)
        }
      }
      setLoadError(null)
      setForbidden(false)
    } catch (caught) {
      const failure = classifyLoadFailure(caught)
      if (failure.kind === 'unauthorized') {
        setToken(null)
        navigate('/login')
        return
      }
      if (failure.kind === 'forbidden') {
        setForbidden(true)
      } else {
        setLoadError(failure.message)
      }
    } finally {
      setLoading(false)
    }
  }, [navigate])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function save(
    kind: string,
    values: Record<string, string>,
    fields: readonly (readonly [string, string])[],
  ) {
    setFormErrors((current) => ({ ...current, [kind]: null }))
    setSaving(kind)
    const config: Record<string, string> = {}
    for (const [key] of fields) {
      const value = values[key] ?? ''
      if (value !== '' && !value.startsWith('******')) {
        config[key] = value
      }
    }
    try {
      await upsertIntegration(kind, config)
      message.success(kind === 'smtp' ? 'SMTP 已保存' : '短信已保存')
      await refresh()
    } catch (caught) {
      setFormErrors((current) => ({
        ...current,
        [kind]: caught instanceof ApiError ? caught.message : '保存失败',
      }))
    } finally {
      setSaving(null)
    }
  }

  const columns: NonNullable<TableProps<IntegrationRow>['columns']> = [
    { title: '类型', dataIndex: 'kind' },
    { title: '状态', dataIndex: 'status', render: (value: string) => statusLabel(value) },
  ]

  const renderFields = (
    fields: readonly (readonly [string, string])[],
    values: Record<string, string>,
    onChange: (key: string, value: string) => void,
  ) =>
    fields.map(([key, label]) => (
      <Form.Item key={key} label={label}>
        {key.toLowerCase().includes('secret') || key === 'password' ? (
          <Input.Password
            aria-label={label}
            value={values[key] ?? ''}
            onChange={(event) => onChange(key, event.target.value)}
          />
        ) : (
          <Input
            aria-label={label}
            value={values[key] ?? ''}
            onChange={(event) => onChange(key, event.target.value)}
          />
        )}
      </Form.Item>
    ))

  if (forbidden) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>集成配置</Typography.Title>
        <PageState kind='forbidden' />
      </div>
    )
  }

  if (loadError !== null) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>集成配置</Typography.Title>
        <PageState kind='error' message={loadError} onRetry={() => void refresh()} />
      </div>
    )
  }

  return (
    <div className='v3-page'>
      <Typography.Title level={3}>集成配置</Typography.Title>

      <Card title='已接入服务'>
        <Table<IntegrationRow>
          rowKey='kind'
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: <PageState kind='empty' title='还没有接入任何服务' /> }}
        />
      </Card>

      <Card title='SMTP 邮件'>
        <Form layout='vertical' onFinish={() => void save('smtp', smtp, SMTP_FIELDS)}>
          {renderFields(SMTP_FIELDS, smtp, (key, value) =>
            setSmtp((current) => ({ ...current, [key]: value })),
          )}
          {formErrors.smtp !== undefined && formErrors.smtp !== null && (
            <Alert
              type='error'
              showIcon
              message={formErrors.smtp}
              style={{ marginBottom: space.md }}
            />
          )}
          <Button type='primary' htmlType='submit' loading={saving === 'smtp'}>
            保存 SMTP
          </Button>
        </Form>
      </Card>

      <Card title='阿里云短信'>
        <Form layout='vertical' onFinish={() => void save('aliyun_sms', sms, SMS_FIELDS)}>
          {renderFields(SMS_FIELDS, sms, (key, value) =>
            setSms((current) => ({ ...current, [key]: value })),
          )}
          {formErrors.aliyun_sms !== undefined && formErrors.aliyun_sms !== null && (
            <Alert
              type='error'
              showIcon
              message={formErrors.aliyun_sms}
              style={{ marginBottom: space.md }}
            />
          )}
          <Button htmlType='submit' loading={saving === 'aliyun_sms'}>
            保存短信
          </Button>
        </Form>
      </Card>
    </div>
  )
}
