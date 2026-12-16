import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Button, Form, Input, Typography } from 'antd'
import { PageState } from '../components/PageState'
import { space } from '../design/tokens'
import { ApiError, bootstrap, fetchBootstrapStatus } from '../api'

export interface BootstrapValues {
  orgName: string
  adminName?: string
  adminEmail: string
  adminPassword: string
}

export function BootstrapForm(props: {
  onSubmit: (values: BootstrapValues) => void
  error: string | null
  saving?: boolean
}) {
  return (
    <Form<BootstrapValues> layout='vertical' onFinish={props.onSubmit}>
      <Form.Item
        name='orgName'
        label='组织名称'
        rules={[{ required: true, message: '请输入组织名称' }]}
      >
        <Input />
      </Form.Item>
      <Form.Item name='adminName' label='管理员名称'>
        <Input />
      </Form.Item>
      <Form.Item
        name='adminEmail'
        label='管理员邮箱'
        rules={[
          { required: true, message: '请输入管理员邮箱' },
          { type: 'email', message: '邮箱格式不正确' },
        ]}
      >
        <Input autoComplete='email' />
      </Form.Item>
      <Form.Item
        name='adminPassword'
        label='管理员密码'
        rules={[{ required: true, min: 8, message: '密码至少 8 位' }]}
      >
        <Input.Password autoComplete='new-password' />
      </Form.Item>
      {props.error !== null && (
        <Alert type='error' showIcon message={props.error} style={{ marginBottom: space.lg }} />
      )}
      <Button type='primary' htmlType='submit' block loading={props.saving}>
        创建
      </Button>
    </Form>
  )
}

export function BootstrapPage() {
  const navigate = useNavigate()
  const [checked, setChecked] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function check() {
    setChecked(false)
    setStatusError(null)
    try {
      const status = await fetchBootstrapStatus()
      setInitialized(status.initialized)
    } catch (caught) {
      setStatusError(caught instanceof ApiError ? caught.message : '状态检查失败')
    } finally {
      setChecked(true)
    }
  }

  useEffect(() => {
    void check()
  }, [])

  async function submit(values: BootstrapValues) {
    setError(null)
    setSaving(true)
    try {
      await bootstrap({
        org_name: values.orgName,
        admin_email: values.adminEmail,
        admin_password: values.adminPassword,
        // Login resolves settings by hostname, so the setting must be created for it too.
        domain_name: location.hostname,
        ...(values.adminName?.trim() ? { admin_name: values.adminName } : {}),
      })
      navigate('/login')
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '初始化失败')
    } finally {
      setSaving(false)
    }
  }

  if (!checked) {
    return (
      <main className='panel'>
        <PageState kind='loading' rows={3} />
      </main>
    )
  }
  if (statusError !== null) {
    return (
      <main className='panel'>
        <PageState kind='error' message={statusError} onRetry={() => void check()} />
      </main>
    )
  }
  if (initialized) {
    return (
      <main className='panel'>
        <PageState
          kind='empty'
          title='系统已初始化'
          action={<Button href='/login'>去登录</Button>}
        />
      </main>
    )
  }

  return (
    <main className='panel'>
      <div className='auth-brand'>
        <span className='brand-mark' aria-hidden='true'>
          K
        </span>
        <div>
          <p className='auth-brand-title'>CoreKG</p>
          <p className='auth-brand-subtitle'>首次部署初始化向导</p>
        </div>
      </div>
      <Typography.Title level={3}>初始化</Typography.Title>
      <BootstrapForm onSubmit={(values) => void submit(values)} error={error} saving={saving} />
    </main>
  )
}
