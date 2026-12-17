import { useEffect, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { Tooltip } from 'antd'
import {
  ApartmentOutlined,
  CloudUploadOutlined,
  ControlOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  HomeOutlined,
  ProfileOutlined,
  QuestionCircleOutlined,
  SearchOutlined,
  SettingOutlined,
  ShareAltOutlined,
  TableOutlined,
  TagsOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { useNamespacePluginsStore } from '../namespace/plugins'
import { useNamespaceStore } from '../namespace/store'
import { sidebarSections, type SidebarItemId } from './navigation'
import { NamespaceSwitcher } from './NamespaceSwitcher'

const ITEM_ICONS: Record<SidebarItemId, ReactNode> = {
  overview: <HomeOutlined />,
  sources: <CloudUploadOutlined />,
  docs: <FileTextOutlined />,
  search: <SearchOutlined />,
  workflows: <ApartmentOutlined />,
  database: <DatabaseOutlined />,
  tags: <TagsOutlined />,
  lexicon: <ProfileOutlined />,
  graph: <ShareAltOutlined />,
  excel: <TableOutlined />,
  qa: <QuestionCircleOutlined />,
  capabilities: <ControlOutlined />,
  settings: <SettingOutlined />,
}

export interface NamespaceSidebarProps {
  namespaceId: string
  collapsed?: boolean
  onNavigate?: () => void
  onToggleCollapse?: () => void
}

export function NamespaceSidebar({
  namespaceId,
  collapsed = false,
  onNavigate,
  onToggleCollapse,
}: NamespaceSidebarProps): ReactNode {
  const { t } = useTranslation('pages')
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const entry = useNamespacePluginsStore((state) => state.entries[namespaceId])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const isAdmin = namespaces.find((item) => item.id === namespaceId)?.is_admin === true

  useEffect(() => {
    if (namespaceId === '') return
    if (entry === undefined || (!entry.loaded && !entry.loading)) {
      void loadPlugins(namespaceId)
    }
  }, [entry, loadPlugins, namespaceId])

  const pluginsFailed = entry?.error !== null && entry?.error !== undefined
  const sections = sidebarSections({
    namespaceId,
    isAdmin,
    plugins: entry?.loaded === true && !pluginsFailed ? entry.items : undefined,
    pluginsFailed,
  })

  return (
    <aside
      className={`v3-shell-sidebar${collapsed ? ' is-collapsed' : ''}`}
      aria-label={t('v3.namespace.shell.navLabel')}
    >
      <div className="v3-shell-sidebar-head">
        <NamespaceSwitcher />
      </div>
      <nav aria-label={t('v3.namespace.shell.navLabel')} className="v3-sidebar-nav">
        {sections
          .filter((section) => section.items.length > 0)
          .map((section) => (
            <div key={section.id} className="v3-sidebar-section">
              <h2 className="v3-sidebar-section-title">{t(section.titleKey)}</h2>
              <div className="v3-sidebar-items">
                {section.items.map((item) => {
                  const label = t(item.labelKey)
                  const link = (
                    <NavLink
                      key={item.id}
                      to={item.path}
                      className={({ isActive }) =>
                        `v3-sidebar-item${isActive ? ' active' : ''}`
                      }
                      aria-label={collapsed ? label : undefined}
                      onClick={onNavigate}
                    >
                      <span className="v3-sidebar-item-icon" aria-hidden>
                        {ITEM_ICONS[item.id]}
                      </span>
                      <span className="v3-sidebar-item-label">{label}</span>
                    </NavLink>
                  )
                  return collapsed ? (
                    <Tooltip key={item.id} title={label} placement="right">
                      {link}
                    </Tooltip>
                  ) : (
                    link
                  )
                })}
              </div>
            </div>
          ))}
      </nav>
      <div className="v3-sidebar-footer">
        {onToggleCollapse !== undefined && (
          <Tooltip
            title={
              collapsed
                ? t('v3.namespace.shell.expand')
                : t('v3.namespace.shell.collapse')
            }
            placement="right"
          >
            <button
              type="button"
              className="v3-sidebar-item v3-sidebar-toggle"
              aria-label={
                collapsed
                  ? t('v3.namespace.shell.expand')
                  : t('v3.namespace.shell.collapse')
              }
              onClick={onToggleCollapse}
            >
              <span className="v3-sidebar-item-icon" aria-hidden>
                {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              </span>
              <span className="v3-sidebar-item-label">
                {collapsed
                  ? t('v3.namespace.shell.expand')
                  : t('v3.namespace.shell.collapse')}
              </span>
            </button>
          </Tooltip>
        )}
        <Tooltip title={collapsed ? t('v3.namespace.shell.allNamespaces') : undefined} placement="right">
          <Link
            to="/namespaces"
            className="v3-sidebar-item"
            aria-label={collapsed ? t('v3.namespace.shell.allNamespaces') : undefined}
            onClick={onNavigate}
          >
            <span className="v3-sidebar-item-icon" aria-hidden>
              <UnorderedListOutlined />
            </span>
            <span className="v3-sidebar-item-label">
              {t('v3.namespace.shell.allNamespaces')}
            </span>
          </Link>
        </Tooltip>
      </div>
    </aside>
  )
}
