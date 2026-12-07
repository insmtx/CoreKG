import { useEffect, useState } from 'react'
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
import { space } from '../design/tokens'
import {
  ApiError,
  listJwtSettings,
  rotateJwtSetting,
  upsertJwtSetting,
  type JwtSettingRow,
} from '../api'

export function JwtSettingsPage() {
  const { message } = App.useApp()
  const [rows, setRows] = useState<JwtSettingRow[]>([])
  const [issuer, setIssuer] = useState('corekg')
  const [expireSeconds, setExpireSeconds] = useState('1728000')
  const [secret, setSecret] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function refresh() {
    setLoading(true)
    try {
      setRows((await listJwtSettings()).items)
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

  async function submit() {
    const seconds = Number(expireSeconds)
    if (issuer.trim() === '') {
      setError('请填写 issuer')
      return
    }
    if (!Number.isInteger(seconds) || seconds < 1) {
      setError('有效期需为正整数秒')
      return
    }
    setError(null)
    try {
      await upsertJwtSetting({ issuer, expire_seconds: seconds })
      message.success('JWT 配置已保存')
      await refresh()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '保存失败')
    }
  }

  async function rotate(target: string) {
    setError(null)
    try {
      const result = await rotateJwtSetting(target)
      setSecret(result.secret)
      message.success('secret 已轮换')
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '轮换失败')
    }
  }

  const columns: NonNullable<TableProps<JwtSettingRow>['columns']> = [
    { title: 'Issuer', dataIndex: 'issuer' },
    { title: '有效期（秒）', dataIndex: 'expireSeconds' },
    { title: '受众', dataIndex: 'audience' },
    { title: '状态', dataIndex: 'status' },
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
          <Button size='small' danger>
            轮换 secret
          </Button>
        </Popconfirm>
      ),
    },
  ]

  return (
    <div className='flex flex-col gap-4'>
      <Typography.Title level={3}>JWT 配置</Typography.Title>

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

      {secret !== null && (
        <Alert
          type='warning'
          showIcon
          message='新 secret 只显示一次，请立即保存'
          description={<Typography.Text code>{secret}</Typography.Text>}
        />
      )}

      <Card title='已配置 issuer'>
        <Table<JwtSettingRow>
          rowKey='issuer'
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={false}
        />
      </Card>

      <Card title='新建 / 更新 issuer'>
        <Form layout='vertical' onFinish={() => void submit()}>
          <Form.Item label='Issuer'>
            <Input value={issuer} onChange={(event) => setIssuer(event.target.value)} />
          </Form.Item>
          <Form.Item label='有效期（秒）' extra='需为正整数'>
            <Input
              inputMode='numeric'
              value={expireSeconds}
              onChange={(event) => setExpireSeconds(event.target.value)}
            />
          </Form.Item>
          <Button type='primary' htmlType='submit' style={{ marginTop: space.sm }}>
            保存
          </Button>
        </Form>
      </Card>
    </div>
  )
}
