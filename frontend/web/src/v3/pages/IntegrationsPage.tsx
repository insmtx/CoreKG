import { useEffect, useState } from 'react'
import { Alert, App, Button, Card, Form, Input, Table, Typography } from 'antd'
import type { TableProps } from 'antd'
import { PageState } from '../components/PageState'
import { space } from '../design/tokens'
import { ApiError, listIntegrations, upsertIntegration, type IntegrationRow } from '../api'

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
  const { message } = App.useApp()
  const [rows, setRows] = useState<IntegrationRow[]>([])
  const [smtp, setSmtp] = useState<Record<string, string>>({})
  const [sms, setSms] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function refresh() {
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
      setError(null)
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  async function save(
    kind: string,
    values: Record<string, string>,
    fields: readonly (readonly [string, string])[],
  ) {
    setError(null)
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
      setError(caught instanceof ApiError ? caught.message : '保存失败')
    }
  }

  const columns: NonNullable<TableProps<IntegrationRow>['columns']> = [
    { title: '类型', dataIndex: 'kind' },
    { title: '状态', dataIndex: 'status' },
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
            value={values[key] ?? ''}
            onChange={(event) => onChange(key, event.target.value)}
          />
        ) : (
          <Input
            value={values[key] ?? ''}
            onChange={(event) => onChange(key, event.target.value)}
          />
        )}
      </Form.Item>
    ))

  return (
    <div className='flex flex-col gap-4'>
      <Typography.Title level={3}>集成配置</Typography.Title>

      {error !== null && (
        <Alert
          type='error'
          showIcon
          message={error}
          action={
            <Button size='small' onClick={() => void refresh()}>
              重试
            </Button>
          }
        />
      )}

      <Card title='已接入服务'>
        <Table<IntegrationRow>
          rowKey='kind'
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={false}
          locale={{ emptyText: <PageState kind='empty' title='还没有接入任何服务' /> }}
        />
      </Card>

      <Card title='SMTP 邮件'>
        <Form layout='vertical' onFinish={() => void save('smtp', smtp, SMTP_FIELDS)}>
          {renderFields(SMTP_FIELDS, smtp, (key, value) =>
            setSmtp((current) => ({ ...current, [key]: value })),
          )}
          <Button type='primary' htmlType='submit' style={{ marginTop: space.sm }}>
            保存 SMTP
          </Button>
        </Form>
      </Card>

      <Card title='阿里云短信'>
        <Form layout='vertical' onFinish={() => void save('aliyun_sms', sms, SMS_FIELDS)}>
          {renderFields(SMS_FIELDS, sms, (key, value) =>
            setSms((current) => ({ ...current, [key]: value })),
          )}
          <Button type='primary' htmlType='submit' style={{ marginTop: space.sm }}>
            保存短信
          </Button>
        </Form>
      </Card>
    </div>
  )
}
