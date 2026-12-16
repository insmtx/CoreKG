import { FC } from 'react'
import { App } from 'antd'
import { useMount } from 'ahooks'
import { useTranslation } from 'react-i18next'
import { AppIcon } from 'tdesign-icons-react'
import { cn } from '@/utils'
import { Layout } from '@/components/Layout/Layout'
import { MenuWrapper } from '@/components/Layout/MenuWrapper'
import { useMatchRoute } from '@/hooks/useMatchRoute'
import useLocalStore from '@/stores/local'
import { useNamespaceStore } from '@/v3/namespace/store'
import SettingsSidebar from './SettingsSidebar'
// 知识精灵
import Elf from './images/elf.svg?react'
import MemberManagement from './images/member-management.svg?react'
import User from './images/user.svg?react'

const Menu: FC = () => {
  const { t } = useTranslation('pages')
  const { pathname } = useLocation()
  const items = [
    {
      name: t('settings.memberManagement'),
      path: '/settings',
      icon: <MemberManagement />,
    },
    {
      name: '模型设置',
      path: '/settings/model',
      icon: <AppIcon />,
    },
    // { name: '知识精灵', path: '/settings/elf', icon: <Elf /> },
  ]
  return (
    <MenuWrapper hiddenCollapseIcon>
      <div className='flex flex-col px-4 gap-3'>
        {items.map((item) => {
          const { name, path, icon } = item
          const active = (() => {
            if (path === '/settings') return path === pathname
            return pathname.startsWith(path)
          })()
          return (
            <Link
              key={path}
              to={path}
              className={cn(
                'w-full rounded-md px-3 py-2.5',
                'flex items-center gap-2',
                'text-body font-medium transition-colors duration-150 ease-out',
                {
                  'bg-[var(--color-primary-bg)] text-[var(--color-primary)]': active,
                  'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-page)] hover:text-[var(--color-text-primary)]':
                    !active,
                },
              )}
            >
              {icon}
              {name}
            </Link>
          )
        })}
      </div>
    </MenuWrapper>
  )
}

const SettingLayout: FC = () => {
  const { pathname } = useLocation()
  const { t: tM } = useTranslation('messages')
  const { message } = App.useApp()
  const navigate = useNavigate()
  const uinList = useLocalStore((state) => state.uinList)
  const userInfo = useLocalStore((state) => state.userInfo)
  const token = useLocalStore((state) => state.token)
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentNamespaceId = useNamespaceStore((state) => state.currentId)
  const namespacesLoaded = useNamespaceStore((state) => state.loaded)
  const loadNamespaces = useNamespaceStore((state) => state.load)
  const currentUin = useMemo(() => {
    return uinList.find((item) => '' + item.id === '' + userInfo.uinId)
  }, [uinList, userInfo.uinId])
  const isNamespaceAdmin =
    namespaces.find((item) => item.id === currentNamespaceId)?.is_admin === true
  const namespaceSettingPaths = [
    '/settings/tag-group',
    '/settings/tag',
    '/settings/synonym',
    '/settings/industry-term',
  ]
  const isNamespaceSetting = namespaceSettingPaths.includes(pathname)
  const isSysAdmin = currentUin?.role === 'sys_admin'

  useEffect(() => {
    if (token && !namespacesLoaded) void loadNamespaces()
  }, [token, namespacesLoaded, loadNamespaces])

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
    if (
      isNamespaceSetting &&
      (namespacesLoaded || !token) &&
      !isNamespaceAdmin
    ) {
      navigate('/', { replace: true })
      message.warning('只有命名空间管理员可以管理标签与词表')
    }
  }, [
    pathname,
    isSysAdmin,
    isNamespaceSetting,
    namespacesLoaded,
    token,
    isNamespaceAdmin,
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
  if (isNamespaceSetting && !isNamespaceAdmin) {
    return null
  }
  return (
    <Layout>
      <SettingsSidebar />
    </Layout>
  )
}
export default SettingLayout
