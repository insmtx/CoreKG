import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Collapse,
  Form,
  Input,
  Popconfirm,
  Space,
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
  createLoginSetting,
  deleteLoginSetting,
  listLoginSettings,
  setToken,
  updateLoginSetting,
  type LoginSettingRow,
} from '../api'

const PRIMARY_FLAGS = [
  ['is_enable_password', '密码登录'],
  ['is_enable_email', '邮箱验证码'],
  ['is_enable_phone', '短信验证码'],
  ['allow_register', '允许注册'],
] as const

const ADVANCED_FLAGS = [
  ['is_enable_wechat', '微信网页/公众号'],
  ['is_enable_wechatcom', '企业微信'],
] as const

interface Form {
  domain_name: string
  path: string
  title: string
  image_url: string
  app_id: string
  app_id_com: string
  agent_id: string
  github_client_id: string
  login_url: string
  wechat_web_secret: string
  wechat_com_secret: string
  github_client_secret: string
  wechat_token: string
  wechat_aes_key: string
  is_enable_password: string
  is_enable_email: string
  is_enable_phone: string
  is_enable_wechat: string
  is_enable_wechatcom: string
  allow_register: string
}

const EMPTY: Form = {
  domain_name: location.hostname,
  path: '',
  title: '',
  image_url: '',
  app_id: '',
  app_id_com: '',
  agent_id: '',
  github_client_id: '',
  login_url: '',
  wechat_web_secret: '',
  wechat_com_secret: '',
  github_client_secret: '',
  wechat_token: '',
  wechat_aes_key: '',
  is_enable_password: 'true',
  is_enable_email: 'true',
  is_enable_phone: 'false',
  is_enable_wechat: 'false',
  is_enable_wechatcom: 'false',
  allow_register: 'false',
}

function toForm(row: LoginSettingRow): Form {
  return {
    ...EMPTY,
    domain_name: row.domainName,
    path: row.path ?? '',
    title: row.title ?? '',
    image_url: row.imageUrl ?? '',
    app_id: row.appId ?? '',
    app_id_com: row.appIdCom ?? '',
    agent_id: row.agentId ?? '',
    github_client_id: row.githubClientId ?? '',
    login_url: row.loginUrl ?? '',
    is_enable_password: String(row.isEnablePassword),
    is_enable_email: String(row.isEnableEmail),
    is_enable_phone: String(row.isEnablePhone),
    is_enable_wechat: String(row.isEnableWechat),
    is_enable_wechatcom: String(row.isEnableWechatcom),
    allow_register: String(row.allowRegister),
  }
}

function toPayload(form: Form): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    domain_name: form.domain_name.trim(),
    path: form.path.trim() === '' ? null : form.path.trim(),
    title: form.title.trim() === '' ? null : form.title.trim(),
    image_url: form.image_url.trim() === '' ? null : form.image_url.trim(),
    app_id: form.app_id.trim() === '' ? null : form.app_id.trim(),
    app_id_com: form.app_id_com.trim() === '' ? null : form.app_id_com.trim(),
    agent_id: form.agent_id.trim() === '' ? null : form.agent_id.trim(),
    github_client_id:
      form.github_client_id.trim() === '' ? null : form.github_client_id.trim(),
    login_url: form.login_url.trim() === '' ? null : form.login_url.trim(),
  }
  for (const [key] of [...PRIMARY_FLAGS, ...ADVANCED_FLAGS]) {
    payload[key] = form[key as keyof Form] === 'true'
  }
  const secretKeys = [
    'wechat_web_secret',
    'wechat_com_secret',
    'github_client_secret',
    'wechat_token',
    'wechat_aes_key',
  ] as const
  for (const key of secretKeys) {
    if (form[key].trim() !== '') {
      payload[key] = form[key]
    }
  }
  return payload
}

export function LoginSettingsPage() {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [rows, setRows] = useState<LoginSettingRow[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Form>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [tableError, setTableError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      setRows((await listLoginSettings()).items)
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

  function set(field: keyof Form, value: string) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  async function submit() {
    setFormError(null)
    if (form.domain_name.trim() === '') {
      setFormError('请填写域名')
      return
    }
    setSaving(true)
    try {
      const payload = toPayload(form)
      if (editingId === null) {
        await createLoginSetting(payload)
        message.success('登录配置已创建')
      } else {
        await updateLoginSetting(editingId, payload)
        message.success('登录配置已保存')
      }
      setEditingId(null)
      setForm(EMPTY)
      await refresh()
    } catch (caught) {
      setFormError(caught instanceof ApiError ? caught.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function remove(id: string) {
    setTableError(null)
    try {
      await deleteLoginSetting(id)
      if (editingId === id) {
        setEditingId(null)
        setForm(EMPTY)
      }
      message.success('登录配置已删除')
      await refresh()
    } catch (caught) {
      setTableError(caught instanceof ApiError ? caught.message : '删除失败')
    }
  }

  const columns: NonNullable<TableProps<LoginSettingRow>['columns']> = [
    { title: '域名', dataIndex: 'domainName' },
    { title: '路径', render: (_, row) => row.path ?? '/' },
    { title: '标题', render: (_, row) => row.title ?? '—' },
    { title: '状态', dataIndex: 'status', render: (value: string) => statusLabel(value) },
    {
      title: '操作',
      render: (_, row) => (
        <Space>
          <Button
            size='small'
            onClick={() => {
              setEditingId(row.id)
              setForm(toForm(row))
            }}
          >
            编辑
          </Button>
          <Popconfirm
            title='删除这条登录配置？'
            description='删除后该域名将无法登录。'
            okText='删除'
            cancelText='取消'
            okButtonProps={{ danger: true }}
            onConfirm={() => void remove(row.id)}
          >
            <Button size='small' danger>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  if (forbidden) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>登录配置</Typography.Title>
        <PageState kind='forbidden' />
      </div>
    )
  }

  if (loadError !== null) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>登录配置</Typography.Title>
        <PageState kind='error' message={loadError} onRetry={() => void refresh()} />
      </div>
    )
  }

  return (
    <div className='v3-page'>
      <Typography.Title level={3}>登录配置</Typography.Title>

      {tableError !== null && <Alert type='error' showIcon message={tableError} />}

      <Card title='已配置域名'>
        <Table<LoginSettingRow>
          rowKey='id'
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{
            emptyText: <PageState kind='empty' title='还没有登录配置，先在下方新增一条' />,
          }}
        />
      </Card>

      <Card
        title={
          <Space>
            {editingId === null ? '新增配置' : '编辑配置'}
            {editingId !== null && (
              <Button
                size='small'
                onClick={() => {
                  setEditingId(null)
                  setForm(EMPTY)
                }}
              >
                取消编辑
              </Button>
            )}
          </Space>
        }
      >
        <Form layout='vertical' onFinish={() => void submit()}>
          <Form.Item label='域名'>
            <Input
              aria-label='域名'
              value={form.domain_name}
              onChange={(event) => set('domain_name', event.target.value)}
            />
          </Form.Item>
          <Form.Item label='路径前缀'>
            <Input
              aria-label='路径前缀'
              value={form.path}
              onChange={(event) => set('path', event.target.value)}
            />
          </Form.Item>
          <Form.Item label='标题'>
            <Input
              aria-label='标题'
              value={form.title}
              onChange={(event) => set('title', event.target.value)}
            />
          </Form.Item>
          <Form.Item label='Logo 地址'>
            <Input
              aria-label='Logo 地址'
              value={form.image_url}
              onChange={(event) => set('image_url', event.target.value)}
            />
          </Form.Item>
          <Form.Item label='登录后跳转'>
            <Input
              aria-label='登录后跳转'
              value={form.login_url}
              onChange={(event) => set('login_url', event.target.value)}
            />
          </Form.Item>
          <Form.Item label='登录方式'>
            <Space direction='vertical'>
              {PRIMARY_FLAGS.map(([key, label]) => (
                <Checkbox
                  key={key}
                  checked={form[key as keyof Form] === 'true'}
                  onChange={(event) => set(key, String(event.target.checked))}
                >
                  {label}
                </Checkbox>
              ))}
            </Space>
          </Form.Item>
          <Collapse
            items={[
              {
                key: 'advanced',
                label: '高级设置（第三方登录，通常不需要）',
                children: (
                  <>
                    {(
                      [
                        ['app_id', 'App ID'],
                        ['app_id_com', '企业微信 App ID'],
                        ['agent_id', 'Agent ID'],
                        ['github_client_id', 'GitHub Client ID'],
                      ] as const
                    ).map(([key, label]) => (
                      <Form.Item key={key} label={label}>
                        <Input
                          aria-label={label}
                          value={form[key]}
                          onChange={(event) => set(key, event.target.value)}
                        />
                      </Form.Item>
                    ))}
                    <Form.Item label='第三方登录开关'>
                      <Space direction='vertical'>
                        {ADVANCED_FLAGS.map(([key, label]) => (
                          <Checkbox
                            key={key}
                            checked={form[key as keyof Form] === 'true'}
                            onChange={(event) => set(key, String(event.target.checked))}
                          >
                            {label}
                          </Checkbox>
                        ))}
                      </Space>
                    </Form.Item>
                    {(
                      [
                        ['wechat_web_secret', '微信网页 Secret'],
                        ['wechat_com_secret', '企业微信 Secret'],
                        ['github_client_secret', 'GitHub Client Secret'],
                        ['wechat_token', '微信 Token'],
                        ['wechat_aes_key', '微信 AES Key'],
                      ] as const
                    ).map(([key, label]) => (
                      <Form.Item key={key} label={`${label}（留空不变）`}>
                        <Input.Password
                          aria-label={label}
                          value={form[key]}
                          onChange={(event) => set(key, event.target.value)}
                        />
                      </Form.Item>
                    ))}
                  </>
                ),
              },
            ]}
            style={{ marginBottom: space.lg }}
          />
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
