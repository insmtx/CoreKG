import type { ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import globalConfig from '@/config'
import { isEnabled, type FeatureKey } from '@/config/features'
import IndustryTermIcon from '@/assets/icons/settings/industry-term.svg?react'
import SynonymIcon from '@/assets/icons/settings/synonym.svg?react'
import {
  EExpandableStatus,
  SidebarWrapper,
  Item,
} from '@/components/Layout/SidebarWrapper'
import TagIcon from '@/components/Layout/SidebarWrapper/images/tag.svg?react'
import { useMatchRoute } from '@/hooks/useMatchRoute'
import useLocalStore from '@/stores/local'
import { useDeployConfig } from '@/utils/useDeployConfig'
import { useNamespaceStore } from '@/v3/namespace/store'
import CollectIcon from './images/collect.svg?react'
import ExternalDataIcon from './images/external-data.svg?react'
import LikeIcon from './images/like.svg?react'
import MemberSettingIcon from './images/member-setting.svg?react'
import ModelSettingIcon from './images/model-setting.svg?react'
import Order from './images/order.svg?react'
import PhoneIcon from './images/phone.svg?react'
import UserIcon from './images/user.svg?react'
import styles from './index.module.scss'

export type SettingsItem = {
  name: string
  path: string
  icon: ReactNode
}
/** setting item 的组别信息 */
type GroupItem = {
  key: string
  item: SettingsItem
  adminOnly?: boolean
  /** 有值则筛选 */
  versions?: DeployConfig['version'][]
  /** 关闭时隐藏入口 */
  feature?: FeatureKey
  hidden?: boolean
  namespaceOnly?: boolean
}

export default function SettingsSidebar() {
  const { t } = useTranslation('pages')
  const { version, mode } = useDeployConfig()
  const { equalPathActive } = useMatchRoute()
  const { uinList, userInfo, token } = useLocalStore()
  const location = useLocation()
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentNamespaceId = useNamespaceStore((state) => state.currentId)
  const namespacesLoaded = useNamespaceStore((state) => state.loaded)
  const loadNamespaces = useNamespaceStore((state) => state.load)
  const isNamespaceAdmin =
    namespaces.find((item) => item.id === currentNamespaceId)?.is_admin === true
  const currentUin = useMemo(() => {
    return uinList.find((item) => String(item.id) === String(userInfo.uinId))
  }, [uinList, userInfo.uinId])

  const [expandableStatus, setExpandableStatus] = useState<EExpandableStatus>(
    EExpandableStatus.EXPAND,
  )

  useEffect(() => {
    if (token && !namespacesLoaded) void loadNamespaces()
  }, [token, namespacesLoaded, loadNamespaces])

  const groups = useMemo(() => {
    // 环境判断：统一使用 import.meta.env.MODE
    const isDevEnv = import.meta.env.MODE === 'development'
    const isTestEnv = import.meta.env.MODE === 'test'
    const isProdEnv = import.meta.env.MODE === 'production'
    // custom 私有化环境下 cimc 和 h3c 模式均支持这些功能
    const isCimcOrH3cMode =
      version === 'custom' && (mode === 'cimc' || mode === 'h3c')

    // 标签管理、标签分类管理、我的点赞、我的收藏：本地环境、测试环境、生产环境、cimc/h3c环境
    const shouldShowTagManagement =
      isDevEnv || isTestEnv || isProdEnv || isCimcOrH3cMode

    // 同义词管理、行业名词管理：本地环境、测试环境、cimc/h3c环境（不包括生产环境）
    const shouldShowSynonymManagement = isDevEnv || isTestEnv || isCimcOrH3cMode

    // 外部数据源：仅本地环境、测试环境、custom环境且mode为cimc时展示
    const shouldShowExternalDataSource =
      isDevEnv || isTestEnv || (version === 'custom' && mode === 'cimc')

    // 模型管理：本地环境、测试环境均可见；生产环境仅 custom 版本可见
    const shouldShowModelManagement =
      isDevEnv || isTestEnv || version === 'custom'

    const _groups: GroupItem[][] = [
      [
        {
          key: 'profile',
          item: {
            name: t('app.sidebar.personalCenter'),
            path: '/settings/profile',
            icon: <UserIcon />,
          },
        },
        {
          key: 'order-management',
          adminOnly: true,
          versions: ['saas'],
          feature: 'orders',
          item: {
            name: '订单管理',
            path: '/settings/order-management',
            icon: <Order />,
          },
        },
        {
          key: 'my-likes',
          feature: 'likes',
          item: {
            name: '我的点赞',
            path: '/settings/my-likes',
            icon: <LikeIcon />,
          },
          hidden: !shouldShowTagManagement,
        },
        {
          key: 'my-collections',
          feature: 'collections',
          item: {
            name: '我的收藏',
            path: '/settings/my-collections',
            icon: <CollectIcon />,
          },
          hidden: !shouldShowTagManagement,
        },
      ],
      [
        {
          key: 'organization',
          adminOnly: true,
          item: {
            name: t('organization.title'),
            path: '/settings/organization',
            icon: <MemberSettingIcon />,
          },
        },
        {
          key: 'personnel',
          adminOnly: true,
          item: {
            name: t('app.sidebar.contacts'),
            path: '/settings/personnel',
            icon: <PhoneIcon />,
          },
        },
        {
          key: 'account-bindings',
          adminOnly: true,
          feature: 'accountBindings',
          item: {
            name: t('settings.externalDataSource'),
            path: '/settings/account-bindings',
            icon: <ExternalDataIcon />,
          },
          hidden: !shouldShowExternalDataSource,
        },
        {
          key: 'model',
          adminOnly: true,
          feature: 'models',
          item: {
            name: t('app.sidebar.modelManagement'),
            path: '/settings/model',
            icon: <ModelSettingIcon />,
          },
          hidden: !shouldShowModelManagement,
        },
      ],
      // 标签管理和标签分类管理组（加上生产环境）
      [
        {
          key: 'tag',
          feature: 'tags',
          namespaceOnly: true,
          item: {
            name: '标签分类管理',
            path: '/settings/tag-group',
            icon: <TagIcon />,
          },
          hidden: !shouldShowTagManagement,
        },
        {
          key: 'tag',
          feature: 'tags',
          namespaceOnly: true,
          item: {
            name: '标签管理',
            path: '/settings/tag',
            icon: <TagIcon />,
          },
          hidden: !shouldShowTagManagement,
        },
      ],
      // 同义词管理和行业名词管理组（本地环境、测试环境、cimc/h3c环境，不包括生产环境）
      [
        {
          key: 'synonym',
          feature: 'synonyms',
          namespaceOnly: true,
          item: {
            name: '同义词管理',
            path: '/settings/synonym',
            icon: <SynonymIcon />,
          },
          hidden: !shouldShowSynonymManagement,
        },
        {
          key: 'industry-term',
          feature: 'industryTerms',
          namespaceOnly: true,
          item: {
            name: '行业名词管理',
            path: '/settings/industry-term',
            icon: <IndustryTermIcon />,
          },
          hidden: !shouldShowSynonymManagement,
        },
      ],
    ]

    return _groups
  }, [t, version, mode])

  const items: SettingsItem[] = useMemo(() => {
    const targetGroup = groups.find((group) =>
      group.some((item) => location.pathname.includes(item.key)),
    )
    if (targetGroup === undefined) return []
    return targetGroup
      .filter((item) => {
        const { adminOnly, versions, hidden, feature, namespaceOnly } = item
        return (
          !hidden &&
          (feature === undefined || isEnabled(feature)) &&
          (!adminOnly || currentUin?.role === 'sys_admin') &&
          (!namespaceOnly || isNamespaceAdmin) &&
          (!versions || versions.includes(version))
        )
      })
      .map((v) => v.item)
  }, [groups, location.pathname, currentUin?.role, version, isNamespaceAdmin])
  const renderItem = (item: SettingsItem) => {
    return (
      <Link key={item.path} to={item.path}>
        <Item
          active={equalPathActive(item.path)}
          text={item.name}
          icon={item.icon}
        />
      </Link>
    )
  }

  return (
    <SidebarWrapper
      expandableStatus={expandableStatus}
      updateExpandableStatus={setExpandableStatus}
    >
      <div className={styles.settingsSidebar}>{items.map(renderItem)}</div>
    </SidebarWrapper>
  )
}
