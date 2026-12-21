import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import { PageState } from '../components/PageState'
import { space } from '../design/tokens'
import { statusLabel } from '../status'
import {
  ApiError,
  classifyLoadFailure,
  createModelProfile,
  createModelProvider,
  deleteModelProfile,
  deleteModelProvider,
  listModelProfiles,
  listModelProviders,
  listModelQuotas,
  listModelUsage,
  putModelQuota,
  setToken,
  testModelProfile,
  type ModelProfileRow,
  type ModelProviderRow,
  type ModelQuotaRow,
  type ModelUsageRow,
} from '../api'

const SCENES = ['qa', 'embedding', 'rerank', 'extraction'] as const

export function ModelsPage() {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [providers, setProviders] = useState<ModelProviderRow[]>([])
  const [profiles, setProfiles] = useState<ModelProfileRow[]>([])
  const [quotas, setQuotas] = useState<ModelQuotaRow[]>([])
  const [usage, setUsage] = useState<ModelUsageRow[]>([])
  const [probes, setProbes] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [providerError, setProviderError] = useState<string | null>(null)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [quotaError, setQuotaError] = useState<string | null>(null)
  const [tableError, setTableError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [providerName, setProviderName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [secretRef, setSecretRef] = useState('')

  const [providerId, setProviderId] = useState('')
  const [scene, setScene] = useState<string>('qa')
  const [model, setModel] = useState('')
  const [dimensions, setDimensions] = useState('')
  const [priceIn, setPriceIn] = useState('0')
  const [priceOut, setPriceOut] = useState('0')
  const [isPrimary, setIsPrimary] = useState(false)

  const [quotaScene, setQuotaScene] = useState<string>('qa')
  const [monthlyTokens, setMonthlyTokens] = useState('')
  const [monthlyCost, setMonthlyCost] = useState('')
  const [requestsPerMinute, setRequestsPerMinute] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [providerList, profileList, quotaList, usageList] = await Promise.all([
        listModelProviders(),
        listModelProfiles(),
        listModelQuotas(),
        listModelUsage(),
      ])
      setProviders(providerList.items)
      setProfiles(profileList.items)
      setQuotas(quotaList.items)
      setUsage(usageList.items)
      setProviderId((current) => current || (providerList.items[0]?.id ?? ''))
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

  async function addProvider() {
    setProviderError(null)
    if (providerName.trim() === '' || baseUrl.trim() === '') {
      setProviderError('请填写供应商名称与 Base URL')
      return
    }
    setBusy('provider')
    try {
      await createModelProvider({
        name: providerName,
        base_url: baseUrl,
        ...(secretRef === '' ? {} : { secret_ref: secretRef }),
      })
      setProviderName('')
      setBaseUrl('')
      setSecretRef('')
      message.success('供应商已创建')
      await refresh()
    } catch (caught) {
      setProviderError(caught instanceof ApiError ? caught.message : '创建供应商失败')
    } finally {
      setBusy(null)
    }
  }

  async function addProfile() {
    setProfileError(null)
    if (providerId === '') {
      setProfileError('请选择供应商')
      return
    }
    if (model.trim() === '') {
      setProfileError('请填写模型名')
      return
    }
    const dims = dimensions.trim() === '' ? null : Number(dimensions)
    if (dims !== null && (!Number.isInteger(dims) || dims < 1)) {
      setProfileError('向量维度需为正整数')
      return
    }
    const pin = Number(priceIn)
    const pout = Number(priceOut)
    if (!Number.isFinite(pin) || !Number.isFinite(pout) || pin < 0 || pout < 0) {
      setProfileError('价格需为非负数字')
      return
    }
    setBusy('profile')
    try {
      await createModelProfile({
        provider_id: providerId,
        scene,
        model,
        dimensions: dims,
        price_in_per_1k: pin,
        price_out_per_1k: pout,
        is_primary: isPrimary,
      })
      setModel('')
      setDimensions('')
      message.success('模型档案已创建')
      await refresh()
    } catch (caught) {
      setProfileError(caught instanceof ApiError ? caught.message : '创建档案失败')
    } finally {
      setBusy(null)
    }
  }

  async function probe(profile: ModelProfileRow) {
    setTableError(null)
    setBusy(`probe:${profile.id}`)
    try {
      const result = await testModelProfile(profile.id)
      setProbes((current) => ({
        ...current,
        [profile.id]: result.ok
          ? `正常 ${result.latency_ms}ms`
          : `失败：${result.error ?? '未知错误'}`,
      }))
    } catch (caught) {
      setProbes((current) => ({
        ...current,
        [profile.id]: caught instanceof ApiError ? caught.message : '测试失败',
      }))
    } finally {
      setBusy(null)
    }
  }

  async function removeProvider(id: string) {
    setTableError(null)
    setBusy(`delete:${id}`)
    try {
      await deleteModelProvider(id)
      message.success('供应商已删除')
      await refresh()
    } catch (caught) {
      setTableError(caught instanceof ApiError ? caught.message : '删除供应商失败')
    } finally {
      setBusy(null)
    }
  }

  async function removeProfile(id: string) {
    setTableError(null)
    setBusy(`delete:${id}`)
    try {
      await deleteModelProfile(id)
      message.success('模型档案已删除')
      await refresh()
    } catch (caught) {
      setTableError(caught instanceof ApiError ? caught.message : '删除档案失败')
    } finally {
      setBusy(null)
    }
  }

  async function saveQuota() {
    setQuotaError(null)
    if (!isNonNegativeInt(monthlyTokens)) {
      setQuotaError('月 token 需为非负整数')
      return
    }
    if (!isNonNegative(monthlyCost)) {
      setQuotaError('月费用需为非负数字')
      return
    }
    if (!isNonNegativeInt(requestsPerMinute)) {
      setQuotaError('每分钟请求需为非负整数')
      return
    }
    setBusy('quota')
    try {
      await putModelQuota({
        scene: quotaScene,
        monthly_tokens: optionalNumber(monthlyTokens),
        monthly_cost: optionalNumber(monthlyCost),
        requests_per_minute: optionalNumber(requestsPerMinute),
      })
      message.success('配额已保存')
      await refresh()
    } catch (caught) {
      setQuotaError(caught instanceof ApiError ? caught.message : '保存配额失败')
    } finally {
      setBusy(null)
    }
  }

  const providerColumns: NonNullable<TableProps<ModelProviderRow>['columns']> = [
    { title: '名称', dataIndex: 'name' },
    { title: '类型', dataIndex: 'type' },
    { title: 'Base URL', dataIndex: 'base_url' },
    { title: '密钥变量', render: (_, row) => row.secret_ref || '-' },
    { title: '状态', dataIndex: 'status', render: (value: string) => statusLabel(value) },
    {
      title: '操作',
      render: (_, row) => (
        <Popconfirm
          title='删除供应商？'
          description='引用它的模型档案会失去来源。'
          okText='删除'
          cancelText='取消'
          okButtonProps={{ danger: true }}
          onConfirm={() => void removeProvider(row.id)}
        >
          <Button size='small' danger loading={busy === `delete:${row.id}`}>
            删除
          </Button>
        </Popconfirm>
      ),
    },
  ]

  const profileColumns: NonNullable<TableProps<ModelProfileRow>['columns']> = [
    { title: '场景', dataIndex: 'scene' },
    { title: '模型', dataIndex: 'model' },
    { title: '维度', render: (_, row) => row.dimensions ?? '-' },
    { title: '主用', render: (_, row) => (row.is_primary ? '是' : '否') },
    { title: '状态', dataIndex: 'status', render: (value: string) => statusLabel(value) },
    {
      title: '操作',
      render: (_, row) => (
        <Space>
          <Button
            size='small'
            loading={busy === `probe:${row.id}`}
            onClick={() => void probe(row)}
          >
            连通性测试
          </Button>
          {probes[row.id] !== undefined && (
            <Tag color={probes[row.id].startsWith('正常') ? 'success' : 'error'}>
              {probes[row.id]}
            </Tag>
          )}
          <Popconfirm
            title='删除模型档案？'
            description='删除后该场景将不再路由到该模型。'
            okText='删除'
            cancelText='取消'
            okButtonProps={{ danger: true }}
            onConfirm={() => void removeProfile(row.id)}
          >
            <Button size='small' danger loading={busy === `delete:${row.id}`}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  const quotaColumns: NonNullable<TableProps<ModelQuotaRow>['columns']> = [
    { title: '场景', dataIndex: 'scene' },
    { title: '月 token', render: (_, row) => row.monthly_tokens ?? '不限' },
    { title: '月费用', render: (_, row) => row.monthly_cost ?? '不限' },
    { title: '每分钟请求', render: (_, row) => row.requests_per_minute ?? '不限' },
  ]

  const usageColumns: NonNullable<TableProps<ModelUsageRow>['columns']> = [
    { title: '档案', dataIndex: 'profile_id' },
    { title: '周期', dataIndex: 'period_start' },
    { title: '调用', dataIndex: 'calls' },
    { title: '输入 token', dataIndex: 'tokens_in' },
    { title: '输出 token', dataIndex: 'tokens_out' },
    { title: '费用', dataIndex: 'cost' },
  ]

  if (forbidden) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>模型管理</Typography.Title>
        <PageState kind='forbidden' />
      </div>
    )
  }

  if (loadError !== null) {
    return (
      <div className='v3-page'>
        <Typography.Title level={3}>模型管理</Typography.Title>
        <PageState kind='error' message={loadError} onRetry={() => void refresh()} />
      </div>
    )
  }

  return (
    <div className='v3-page'>
      <Typography.Title level={3}>模型管理</Typography.Title>

      {tableError !== null && <Alert type='error' showIcon message={tableError} />}

      <Card title='供应商'>
        <Table<ModelProviderRow>
          rowKey='id'
          columns={providerColumns}
          dataSource={providers}
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: '还没有供应商，先在下方新增一个' }}
        />
        <Form layout='vertical' onFinish={() => void addProvider()} style={{ marginTop: space.lg }}>
          <Form.Item label='名称'>
            <Input
              aria-label='名称'
              value={providerName}
              onChange={(event) => setProviderName(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='Base URL'>
            <Input
              aria-label='Base URL'
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='密钥环境变量' extra='例如 MODEL_API_KEY'>
            <Input
              aria-label='密钥环境变量'
              value={secretRef}
              onChange={(event) => setSecretRef(event.target.value)}
            />
          </Form.Item>
          {providerError !== null && (
            <Alert
              type='error'
              showIcon
              message={providerError}
              style={{ marginBottom: space.md }}
            />
          )}
          <Button type='primary' htmlType='submit' loading={busy === 'provider'}>
            新增供应商
          </Button>
        </Form>
      </Card>

      <Card title='模型档案'>
        <Table<ModelProfileRow>
          rowKey='id'
          columns={profileColumns}
          dataSource={profiles}
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: '还没有模型档案' }}
        />
        <Form layout='vertical' onFinish={() => void addProfile()} style={{ marginTop: space.lg }}>
          <Form.Item label='供应商'>
            <Select
              aria-label='供应商'
              value={providerId || undefined}
              onChange={setProviderId}
              placeholder='选择供应商'
              options={providers.map((provider) => ({
                value: provider.id,
                label: provider.name,
              }))}
            />
          </Form.Item>
          <Form.Item label='场景'>
            <Select
              aria-label='场景'
              value={scene}
              onChange={setScene}
              options={SCENES.map((value) => ({ value, label: value }))}
            />
          </Form.Item>
          <Form.Item label='模型'>
            <Input
              aria-label='模型'
              value={model}
              onChange={(event) => setModel(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='向量维度'>
            <Input
              aria-label='向量维度'
              inputMode='numeric'
              value={dimensions}
              onChange={(event) => setDimensions(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='输入价 / 1k'>
            <Input
              aria-label='输入价 / 1k'
              inputMode='decimal'
              value={priceIn}
              onChange={(event) => setPriceIn(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='输出价 / 1k'>
            <Input
              aria-label='输出价 / 1k'
              inputMode='decimal'
              value={priceOut}
              onChange={(event) => setPriceOut(event.target.value)}
            />
          </Form.Item>
          <Form.Item>
            <Checkbox checked={isPrimary} onChange={(event) => setIsPrimary(event.target.checked)}>
              设为主用
            </Checkbox>
          </Form.Item>
          {profileError !== null && (
            <Alert
              type='error'
              showIcon
              message={profileError}
              style={{ marginBottom: space.md }}
            />
          )}
          <Button htmlType='submit' loading={busy === 'profile'}>
            新增档案
          </Button>
        </Form>
      </Card>

      <Card title='配额'>
        <Table<ModelQuotaRow>
          rowKey='scene'
          columns={quotaColumns}
          dataSource={quotas}
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: '还没有设置配额，默认不限' }}
        />
        <Form layout='vertical' onFinish={() => void saveQuota()} style={{ marginTop: space.lg }}>
          <Form.Item label='场景'>
            <Select
              aria-label='配额场景'
              value={quotaScene}
              onChange={setQuotaScene}
              options={SCENES.map((value) => ({ value, label: value }))}
            />
          </Form.Item>
          <Form.Item label='月 token'>
            <Input
              aria-label='月 token'
              inputMode='numeric'
              value={monthlyTokens}
              onChange={(event) => setMonthlyTokens(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='月费用'>
            <Input
              aria-label='月费用'
              inputMode='decimal'
              value={monthlyCost}
              onChange={(event) => setMonthlyCost(event.target.value)}
            />
          </Form.Item>
          <Form.Item label='每分钟请求'>
            <Input
              aria-label='每分钟请求'
              inputMode='numeric'
              value={requestsPerMinute}
              onChange={(event) => setRequestsPerMinute(event.target.value)}
            />
          </Form.Item>
          {quotaError !== null && (
            <Alert type='error' showIcon message={quotaError} style={{ marginBottom: space.md }} />
          )}
          <Button htmlType='submit' loading={busy === 'quota'}>
            保存配额
          </Button>
        </Form>
      </Card>

      <Card title='本月用量'>
        <Table<ModelUsageRow>
          rowKey={(row) => `${row.profile_id}-${row.period_start}`}
          columns={usageColumns}
          dataSource={usage}
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: '本月还没有调用' }}
        />
      </Card>
    </div>
  )
}

function optionalNumber(value: string): number | null {
  return value.trim() === '' ? null : Number(value)
}

function isNonNegative(value: string): boolean {
  const number = optionalNumber(value)
  return number === null || (Number.isFinite(number) && number >= 0)
}

function isNonNegativeInt(value: string): boolean {
  const number = optionalNumber(value)
  return number === null || (Number.isInteger(number) && number >= 0)
}
