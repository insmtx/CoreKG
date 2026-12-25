import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Tooltip } from 'antd'
import {
  ApartmentOutlined,
  AuditOutlined,
  CloudUploadOutlined,
  ControlOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  HomeOutlined,
  PartitionOutlined,
  ProfileOutlined,
  QuestionCircleOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SettingOutlined,
  ShareAltOutlined,
  TableOutlined,
  TagsOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { PimcoreSidebar } from '@/components/PimcoreShell'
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
  tasks: <AuditOutlined />,
  chunks: <PartitionOutlined />,
  acl: <SafetyCertificateOutlined />,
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

  const allNamespacesLabel = t('v3.namespace.shell.allNamespaces')
  const allNamespacesLink = (
    <Link
      to="/namespaces"
      className="pimcore-nav-item"
      aria-label={collapsed ? allNamespacesLabel : undefined}
      onClick={onNavigate}
    >
      <span className="pimcore-nav-item-icon" aria-hidden>
        <UnorderedListOutlined />
      </span>
      <span className="pimcore-nav-item-label">{allNamespacesLabel}</span>
    </Link>
  )

  return (
    <PimcoreSidebar
      ariaLabel={t('v3.namespace.shell.navLabel')}
      collapsed={collapsed}
      onToggleCollapse={onToggleCollapse}
      collapseLabel={t('v3.namespace.shell.collapse')}
      expandLabel={t('v3.namespace.shell.expand')}
      onNavigate={onNavigate}
      header={<NamespaceSwitcher />}
      sections={sections
        .filter((section) => section.items.length > 0)
        .map((section) => ({
          id: section.id,
          title: t(section.titleKey),
          items: section.items.map((item) => ({
            key: item.id,
            label: t(item.labelKey),
            icon: ITEM_ICONS[item.id],
            to: item.path,
          })),
        }))}
      footer={
        collapsed ? (
          <Tooltip title={allNamespacesLabel} placement="right">
            {allNamespacesLink}
          </Tooltip>
        ) : (
          allNamespacesLink
        )
      }
    />
  )
}
