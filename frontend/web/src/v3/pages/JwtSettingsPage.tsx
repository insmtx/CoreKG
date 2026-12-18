import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Form,
  Input,
  Popconfirm,
  Table,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import { PageState } from '../components/PageState'
import { space } from '../design/tokens'
import { statusLabel } from '../status'
import {
  ApiError,
  classifyLoadFailure,
  listJwtSettings,
  rotateJwtSetting,
  setToken,
  upsertJwtSetting,
  type JwtSettingRow,
} from '../api'

export function JwtSettingsPage() {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [rows, setRows] = useState<JwtSettingRow[]>([])
  const [issuer, setIssuer] = useState('corekg')
  const [expireSeconds, setExpireSeconds] = useState('1728000')
  const [secret, setSecret] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [tableError, setTableError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [rotating, setRotating] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      setRows((await listJwtSettings()).items)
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

  async function submit() {
    setFormError(null)
    const seconds = Number(expireSeconds)
    if (issuer.trim() === '') {
      setFormError('请填写 issuer')
      return
    }
    if (!Number.isInteger(seconds) || seconds < 1) {
      setFormError('有效期需为正整数秒')
      return
    }
    setSaving(true)
    try {
      await upsertJwtSetting({ issuer, expire_seconds: seconds })
      message.success('JWT 配置已保存')
      await refresh()
    } catch (caught) {
      setFormError(caught instanceof ApiError ? caught.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function rotate(target: string) {
    setTableError(null)
    setRotating(target)
    try {
      const result = await rotateJwtSetting(target)
      setSecret(result.secret)
      message.success('secret 已轮换')
    } catch (caught) {
      setTableError(caught instanceof ApiError ? caught.message : '轮换失败')
    } finally {
      setRotating(null)
    }
  }

  const columns: NonNullable<TableProps<JwtSettingRow>['columns']> = [
    { title: 'Issuer', dataIndex: 'issuer' },
    { title: '有效期（秒）', dataIndex: 'expireSeconds' },
    { title: '受众', dataIndex: 'audience' },
    { title: '状态', dataIndex: 'status', render: (value: string) => statusLabel(value) },
    {
      title: '操作',
      render: (_, row) => (
        <Popconfirm
          title='轮换 secret？'
          description='轮换后签发的旧 token 全部失效。'
          okText='轮换'
          cancelText='取消'
          okButtonProps={{ danger: true }}
          onConfirm={() => void rotate(row.issuer)}
        >
          <Button size='small' danger loading={rotating === row.issuer}>
            轮换 secret
          </Button>
        </Popconfirm>
      ),
    },
  ]

  if (forbidden) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>JWT 配置</Typography.Title>
        <PageState kind='forbidden' />
      </div>
    )
  }

  if (loadError !== null) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>JWT 配置</Typography.Title>
        <PageState kind='error' message={loadError} onRetry={() => void refresh()} />
      </div>
    )
  }

  return (
    <div className='v3-page'>
      <Typography.Title level={3}>JWT 配置</Typography.Title>

      {tableError !== null && <Alert type='error' showIcon message={tableError} />}

      {secret !== null && (
        <Alert
          type='warning'
          showIcon
          message='新 secret 只显示一次，请立即保存'
          description={
            <Typography.Text code style={{ wordBreak: 'break-all' }}>
              {secret}
            </Typography.Text>
          }
        />
      )}

      <Card title='已配置 issuer'>
        <Table<JwtSettingRow>
          rowKey='issuer'
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: '还没有配置 issuer' }}
        />
      </Card>

      <Card title='新建 / 更新 issuer'>
        <Form layout='vertical' onFinish={() => void submit()}>
          <Form.Item label='Issuer'>
            <Input
              aria-label='Issuer'
              value={issuer}
              onChange={(event) => setIssuer(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='有效期（秒）' extra='需为正整数'>
            <Input
              aria-label='有效期（秒）'
              inputMode='numeric'
              value={expireSeconds}
              onChange={(event) => setExpireSeconds(event.target.value)}
            />
          </Form.Item>
          {formError !== null && (
            <Alert type='error' showIcon message={formError} style={{ marginBottom: space.md }} />
          )}
          <Button type='primary' htmlType='submit' loading={saving}>
            保存
          </Button>
        </Form>
      </Card>
    </div>
  )
}
