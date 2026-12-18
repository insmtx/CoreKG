import { useMemo, type ReactNode } from 'react'
import { useMatch, useNavigate } from 'react-router-dom'
import { App, Button, Dropdown, Space, Tooltip, Typography, type MenuProps } from 'antd'
import { MenuOutlined, SearchOutlined, UserOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import useLocalStore from '@/stores/local'
import { PimcoreTopbar } from '@/components/PimcoreShell'
import { useNamespaceStore } from '../namespace/store'

export function TopBar(props: {
  onOpenMenu: () => void
  onOpenPalette: () => void
}): ReactNode {
  const { onOpenMenu, onOpenPalette } = props
  const { t } = useTranslation('pages')
  const { modal } = App.useApp()
  const navigate = useNavigate()
  const userInfo = useLocalStore((state) => state.userInfo)
  const uinList = useLocalStore((state) => state.uinList)
  const setLogout = useLocalStore((state) => state.setLogout)
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentId = useNamespaceStore((state) => state.currentId)
  const nestedMatch = useMatch('/namespaces/:id/*')
  const rootMatch = useMatch('/namespaces/:id')
  const routeNamespaceId = nestedMatch?.params.id ?? rootMatch?.params.id ?? ''
  const currentNamespace =
    namespaces.find((item) => item.id === routeNamespaceId) ??
    namespaces.find((item) => item.id === currentId)

  const currentUin = useMemo(
    () => uinList.find((item) => String(item.id) === String(userInfo.uinId)),
    [uinList, userInfo.uinId],
  )
  const isSysAdmin = currentUin?.role === 'sys_admin'

  const menuItems: MenuProps['items'] = [
    { key: 'profile', label: t('v3.namespace.userMenu.profile') },
    ...(isSysAdmin
      ? [{ key: 'organization', label: t('v3.namespace.userMenu.organization') }]
      : []),
    { type: 'divider' as const },
    { key: 'logout', label: t('v3.namespace.userMenu.logout'), danger: true },
  ]

  function handleMenuClick(key: string) {
    if (key === 'profile') {
      navigate('/settings/profile')
      return
    }
    if (key === 'organization') {
      navigate('/settings/organization')
      return
    }
    if (key === 'logout') {
      modal.confirm({
        title: t('v3.namespace.userMenu.logoutTitle'),
        content: t('v3.namespace.userMenu.logoutConfirm'),
        okText: t('v3.namespace.userMenu.confirm'),
        cancelText: t('v3.namespace.userMenu.cancel'),
        onOk: () => {
          setLogout()
        },
      })
    }
  }

  return (
    <PimcoreTopbar
      left={
        <>
          {routeNamespaceId !== '' && (
            <Button
              className="v3-topbar-menu"
              type="text"
              icon={<MenuOutlined />}
              aria-label={t('v3.namespace.shell.menu')}
              data-v3-menu-button
              onClick={onOpenMenu}
            />
          )}
          <Typography.Text strong className="v3-topbar-title">
            {currentNamespace?.name ?? t('v3.namespace.shell.currentNamespace')}
          </Typography.Text>
        </>
      }
      right={
        <Space size={8} className="v3-topbar-actions">
          <Tooltip title={t('v3.namespace.shell.search')}>
            <Button
              type="text"
              icon={<SearchOutlined />}
              aria-label={t('v3.namespace.shell.search')}
              onClick={onOpenPalette}
            />
          </Tooltip>
          <Dropdown
            menu={{
              items: menuItems,
              onClick: ({ key }) => handleMenuClick(key),
            }}
            trigger={['click']}
            placement="bottomRight"
          >
            <Button
              type="text"
              icon={<UserOutlined />}
              aria-label={t('v3.namespace.userMenu.label')}
            >
              {userInfo.name}
            </Button>
          </Dropdown>
        </Space>
      }
    />
  )
}
