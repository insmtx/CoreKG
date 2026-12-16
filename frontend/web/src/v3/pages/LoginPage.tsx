import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Button, Form, Input, Segmented, Space, Typography } from 'antd'
import { space } from '../design/tokens'
import {
  ApiError,
  chooseUin,
  loginWithEmailCode,
  loginWithPassword,
  setToken,
} from '../api'

type Mode = 'password' | 'email-code'

interface PendingChoice {
  userId: string
  refreshToken: string
  uins: Array<{ id: string; name: string }>
}

interface Credentials {
  username: string
  password?: string
  code?: string
}

export function LoginPage() {
  const navigate = useNavigate()
  const [mode, setMode] = useState<Mode>('password')
  const [choice, setChoice] = useState<PendingChoice | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function submit(values: Credentials) {
    setError(null)
    setSubmitting(true)
    try {
      // The tenant is resolved from the host being visited, not typed by the user.
      const domainName = location.hostname
      const result =
        mode === 'password'
          ? await loginWithPassword({
              username: values.username,
              password: values.password ?? '',
              domain_name: domainName,
            })
          : await loginWithEmailCode({
              email: values.username,
              code: values.code ?? '',
              domain_name: domainName,
            })
      if (result.login_status === 'success') {
        setToken(result.jwt_token)
        navigate('/')
      } else if (result.login_status === 'choose_uin') {
        setChoice({
          userId: result.user_id,
          refreshToken: result.refresh_token,
          uins: result.uins.map((uin) => ({ id: uin.id, name: uin.name })),
        })
      } else {
        setError('该账号尚未开通公司身份')
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '登录失败')
    } finally {
      setSubmitting(false)
    }
  }

  async function pick(uinId: string) {
    if (choice === null) {
      return
    }
    setError(null)
    try {
      const result = await chooseUin({
        user_id: choice.userId,
        refresh_token: choice.refreshToken,
        uin_id: uinId,
      })
      if (result.login_status === 'success') {
        setToken(result.jwt_token)
        navigate('/')
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '切换组织失败')
    }
  }

  if (choice !== null) {
    return (
      <main className='panel'>
        <div className='auth-brand'>
          <span className='brand-mark' aria-hidden='true'>
            K
          </span>
          <div>
            <p className='auth-brand-title'>CoreKG</p>
            <p className='auth-brand-subtitle'>知识库与语义图谱平台</p>
          </div>
        </div>
        <Typography.Title level={3}>选择组织</Typography.Title>
        {error !== null && (
          <Alert type='error' showIcon message={error} style={{ marginBottom: space.lg }} />
        )}
        <Space direction='vertical' style={{ width: '100%' }}>
          {choice.uins.map((uin) => (
            <Button key={uin.id} block onClick={() => void pick(uin.id)}>
              {uin.name}
            </Button>
          ))}
        </Space>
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
          <p className='auth-brand-subtitle'>知识库与语义图谱平台</p>
        </div>
      </div>
      <Typography.Title level={3}>登录</Typography.Title>
      <Form<Credentials> layout='vertical' onFinish={(values) => void submit(values)}>
        <Form.Item label='登录方式'>
          <Segmented
            aria-label='登录方式'
            value={mode}
            onChange={(value) => setMode(value as Mode)}
            options={[
              { label: '密码', value: 'password' },
              { label: '邮箱验证码', value: 'email-code' },
            ]}
          />
        </Form.Item>
        <Form.Item
          name='username'
          label={mode === 'password' ? '邮箱或手机' : '邮箱'}
          rules={[{ required: true, message: '请填写登录账号' }]}
        >
          <Input autoComplete='username' />
        </Form.Item>
        {mode === 'password' ? (
          <Form.Item
            name='password'
            label='密码'
            rules={[{ required: true, message: '请填写密码' }]}
          >
            <Input.Password autoComplete='current-password' />
          </Form.Item>
        ) : (
          <Form.Item
            name='code'
            label='验证码'
            rules={[{ required: true, message: '请填写验证码' }]}
          >
            <Input inputMode='numeric' />
          </Form.Item>
        )}
        {error !== null && (
          <Alert type='error' showIcon message={error} style={{ marginBottom: space.lg }} />
        )}
        <Button type='primary' htmlType='submit' block loading={submitting}>
          登录
        </Button>
      </Form>
      <Typography.Paragraph type='secondary' style={{ marginTop: space.lg }}>
        首次部署请先访问 <a href='/bootstrap'>初始化向导</a>。
      </Typography.Paragraph>
    </main>
  )
}
