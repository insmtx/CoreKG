import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { useNavigate } from 'react-router-dom'
import { App, Breadcrumb, Spin } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  fetchOrganizationProfile,
  updateOrganizationProfile,
} from '@/api/organization'
import SeparatorIcon from '@/assets/separator.svg?react'
import DefaultOrgLogo from '@/components/Layout/SidebarWrapper/images/defaultLogo.svg'
import useLocalStore from '@/stores/local'
import { useDeployConfig } from '@/utils/useDeployConfig'
import styles from './styles.module.scss'

export default function OrganizationManagement() {
  const { t } = useTranslation('pages')
  const { t: tMessages } = useTranslation('messages')
  const navigate = useNavigate()
  const { message } = App.useApp()
  const { title } = useDeployConfig()
  const { uinList, userInfo, updateCurrentOrganization } = useLocalStore()
  // 表单相关状态
  const [loading, setLoading] = useState(true) // 页面初始加载状态
  const [saving, setSaving] = useState(false) // 保存状态

  // 表单数据状态
  const [formState, setFormState] = useState({
    name: '',
    logo: '',
  })
  // 初始数据状态，用于对比是否有变更和重置功能
  const [initialState, setInitialState] = useState({
    name: '',
    logo: '',
  })

  // 获取当前组织信息，用于默认显示
  const currentOrganization = useMemo(() => {
    try {
      const current = uinList.find(
        (unit) => String(unit.id) === String(userInfo.uinId),
      )
      if (current) {
        return {
          name: current.companyName || title,
          logo: current.logo || '',
        }
      }
    } catch (error) {
      console.error('Unable to derive current organization info', error)
    }

    return {
      name: title,
      logo: '',
    }
  }, [title, uinList, userInfo.uinId])

  // 页面初始化：加载组织信息
  useEffect(() => {
    let active = true

    const load = async () => {
      setLoading(true)
      try {
        // 获取组织信息
        const result = await fetchOrganizationProfile()

        if (!active) return

        const normalizedName =
          result?.name?.trim() || currentOrganization.name || ''
        const normalizedLogo = result?.logo || currentOrganization.logo || ''

        // 设置表单数据和初始数据
        setFormState({
          name: normalizedName,
          logo: normalizedLogo,
        })
        setInitialState({
          name: normalizedName,
          logo: normalizedLogo,
        })
        updateCurrentOrganization({
          name: normalizedName,
          logo: normalizedLogo,
        })
      } catch {
        // 获取失败时使用当前组织信息作为fallback
        if (!active) return

        setFormState({
          name: currentOrganization.name || '',
          logo: currentOrganization.logo || '',
        })
        setInitialState({
          name: currentOrganization.name || '',
          logo: currentOrganization.logo || '',
        })
      } finally {
        if (active) {
          setLoading(false)
        }
      }
    }

    load()

    return () => {
      active = false
    }
  }, [
    currentOrganization.logo,
    currentOrganization.name,
    updateCurrentOrganization,
  ])

  // 处理组织名称输入（限制50字符）
  const handleNameChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value
      // 限制最多50字符
      if (value.length > 50) {
        return
      }
      setFormState((prev) => ({
        ...prev,
        name: value,
      }))
    },
    [],
  )

  // 取消修改：重置表单到初始状态
  const handleCancel = useCallback(() => {
    setFormState(initialState)
  }, [initialState])

  // 保存组织信息
  const handleSave = useCallback(async () => {
    const trimmedName = formState.name.trim()

    if (!trimmedName) {
      message.error(tMessages('organizationNameRequired'))
      return
    }

    // 检查是否有变更
    const hasChanges = trimmedName !== initialState.name

    if (!hasChanges) {
      return
    }

    setSaving(true)

    try {
      // 调用API更新组织名称
      await updateOrganizationProfile({
        name: trimmedName,
      })

      // 更新初始状态和表单状态
      setInitialState({
        name: trimmedName,
        logo: formState.logo,
      })
      setFormState((prev) => ({
        ...prev,
        name: trimmedName,
      }))

      // 更新全局状态，同步侧边栏和切换组织弹窗的显示
      updateCurrentOrganization({
        name: trimmedName,
        logo: formState.logo,
      })

      message.success(tMessages('saveSuccess'))
    } catch (error) {
      console.error('Save organization info failed', error)
    } finally {
      setSaving(false)
    }
  }, [
    formState.logo,
    formState.name,
    initialState,
    message,
    tMessages,
    updateCurrentOrganization,
  ])

  // 计算表单是否已被修改（用于按钮状态控制）
  const isDirty = useMemo(() => {
    const trimmedName = formState.name.trim()
    return trimmedName !== initialState.name
  }, [formState.name, initialState.name])

  // 计算是否可以提交（名称非空、有修改）
  const canSubmit = useMemo(() => {
    return formState.name.trim().length > 0 && isDirty
  }, [formState.name, isDirty])

  return (
    <div className='w-full h-full flex flex-col bg-[var(--color-bg-page)]'>
      <div className='w-full h-12 bg-[var(--color-bg-surface)] flex items-center px-5 pt-[2px] border-b border-[var(--color-border)]'>
        <Breadcrumb
          className={styles.layoutHeader}
          separator={<SeparatorIcon />}
          items={[
            {
              title: (
                <button
                  type='button'
                  className='text-sm cursor-pointer hover:text-[var(--color-primary)] font-medium text-[var(--color-text-primary)] bg-transparent border-0 p-0'
                  onClick={() => {
                    navigate(`/`)
                  }}
                >
                  问答
                </button>
              ),
            },
            {
              title: (
                <span className='text-sm font-medium text-[var(--color-text-primary)]'>
                  组织管理
                </span>
              ),
            },
          ]}
        />
      </div>
      <div className='flex-1 overflow-auto p-6 bg-[var(--color-bg-page)]'>
        <div className='flex flex-col h-full justify-between'>
          <div className='flex flex-col gap-4'>
            <h1 className='text-lg font-medium text-[var(--color-text-primary)]'>
              {t('organization.basicInfoTitle')}
            </h1>

            <div className='flex flex-col gap-5'>
              {loading ? (
                <div className='flex justify-center items-center py-20'>
                  <Spin />
                </div>
              ) : (
                <>
                  <div className='bg-[var(--color-bg-page)] px-2.5 py-6 rounded-[10px] flex flex-col gap-2.5'>
                    <div className='w-12 h-12 flex items-center justify-center'>
                      <img
                        src={
                          formState.logo ||
                          currentOrganization.logo ||
                          DefaultOrgLogo
                        }
                        alt={t('organization.logoLabel')}
                        className='w-10 h-10 rounded-full'
                      />
                    </div>
                  </div>

                  <div className='flex flex-col gap-[6px]'>
                    <label className='text-base font-medium text-[var(--color-text-primary)]'>
                      {t('organization.nameLabel')}
                    </label>
                    <div className='border border-[var(--color-border)] h-8 rounded-md w-full max-w-96'>
                      <input
                        id='organization-name'
                        value={formState.name}
                        placeholder={t('organization.namePlaceholder') ?? ''}
                        onChange={handleNameChange}
                        disabled={saving}
                        className='w-full h-full px-2.5 py-[6px] bg-transparent border-none outline-none text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-tertiary)]'
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className='flex gap-[6px] justify-end items-center'>
            <button
              className='px-6 py-2 bg-[var(--color-bg-page)] text-[var(--color-text-primary)] rounded-md text-sm font-medium hover:bg-[var(--color-primary-bg)] disabled:cursor-not-allowed disabled:opacity-50'
              onClick={handleCancel}
              type='button'
              disabled={loading || saving || !isDirty}
            >
              {t('organization.cancel')}
            </button>
            <button
              className={`px-6 py-2 rounded-md text-sm font-medium ${
                canSubmit
                  ? 'bg-[var(--color-primary)] text-[var(--color-bg-surface)] hover:bg-[var(--color-primary-hover)]'
                  : 'bg-[var(--color-primary)] text-[var(--color-bg-surface)]'
              }`}
              onClick={handleSave}
              disabled={!canSubmit || saving}
              type='button'
            >
              {saving ? <Spin size='small' /> : t('organization.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
