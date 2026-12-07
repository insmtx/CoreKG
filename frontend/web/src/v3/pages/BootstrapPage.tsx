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
      <Button type='primary' htmlType='submit' block>
        创建
      </Button>
    </Form>
  )
}

export function BootstrapPage() {
  const navigate = useNavigate()
  const [checked, setChecked] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetchBootstrapStatus()
      .then((status) => {
        setInitialized(status.initialized)
        setChecked(true)
      })
      .catch(() => setChecked(true))
  }, [])

  async function submit(values: BootstrapValues) {
    setError(null)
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
    }
  }

  if (!checked) {
    return (
      <main className='panel'>
        <PageState kind='loading' rows={3} />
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
      <Typography.Title level={3}>初始化</Typography.Title>
      <BootstrapForm onSubmit={(values) => void submit(values)} error={error} />
    </main>
  )
}
