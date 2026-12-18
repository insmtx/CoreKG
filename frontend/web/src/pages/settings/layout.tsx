import { FC, useEffect, useMemo } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { App } from 'antd'
import { useTranslation } from 'react-i18next'
import { PimcoreShell, PimcoreTopbar } from '@/components/PimcoreShell'
import '@/components/PimcoreShell/style.css'
import { VersionBtn } from '@/components/Layout/Header/Version'
import useLocalStore from '@/stores/local'
import SettingsSidebar from './SettingsSidebar'

const SettingLayout: FC = () => {
  const { pathname } = useLocation()
  const { t: tM } = useTranslation('messages')
  const { t: tP } = useTranslation('pages')
  const { message } = App.useApp()
  const navigate = useNavigate()
  const uinList = useLocalStore((state) => state.uinList)
  const userInfo = useLocalStore((state) => state.userInfo)
  const currentUin = useMemo(() => {
    return uinList.find((item) => '' + item.id === '' + userInfo.uinId)
  }, [uinList, userInfo.uinId])
  const isSysAdmin = currentUin?.role === 'sys_admin'

  // 使用useEffect代替useMount，并添加pathname作为依赖
  useEffect(() => {
    if (pathname === '/settings') {
      navigate('/settings/profile', { replace: true })
    }
    if (
      !isSysAdmin &&
      ['/settings/organization', '/settings/personnel'].includes(pathname)
    ) {
      navigate('/', { replace: true })
      message.warning(tM('adminOnlySystemSettingsAccess'))
    }
  }, [
    pathname,
    isSysAdmin,
    navigate,
    message,
    tM,
  ])

  if (
    !isSysAdmin &&
    ['/settings/organization', '/settings/personnel'].includes(pathname)
  ) {
    return null
  }
  return (
    <PimcoreShell
      sidebar={<SettingsSidebar />}
      topbar={
        <PimcoreTopbar
          left={<span>{tP('app.sidebar.systemSettings')}</span>}
          right={<VersionBtn />}
        />
      }
    >
      <Outlet />
    </PimcoreShell>
  )
}
export default SettingLayout
