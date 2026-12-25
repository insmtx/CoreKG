import type { NamespacePluginResponse } from '@corekg/contracts'
import { pluginEntryPath } from '../plugins/catalog'
import { isPluginEnabled } from '../namespace/plugins'

export type SidebarItemId =
  | 'overview'
  | 'sources'
  | 'docs'
  | 'search'
  | 'workflows'
  | 'database'
  | 'tags'
  | 'lexicon'
  | 'graph'
  | 'excel'
  | 'qa'
  | 'capabilities'
  | 'tasks'
  | 'chunks'
  | 'acl'
  | 'settings'

export type SidebarSectionId = 'workbench' | 'capabilities' | 'management'

export interface SidebarItem {
  id: SidebarItemId
  labelKey: `v3.namespace.nav.${SidebarItemId}`
  path: string
}

export interface SidebarSection {
  id: SidebarSectionId
  titleKey: `v3.namespace.groups.${SidebarSectionId}`
  items: SidebarItem[]
}

export function sidebarSections(input: {
  namespaceId: string
  isAdmin: boolean
  plugins: readonly NamespacePluginResponse[] | undefined
  pluginsFailed: boolean
}): SidebarSection[] {
  const { namespaceId, isAdmin, plugins, pluginsFailed } = input
  const encoded = encodeURIComponent(namespaceId)
  const kernelPath = (segment: string) => `/namespaces/${encoded}/${segment}`
  const labelKey = (id: SidebarItemId): `v3.namespace.nav.${SidebarItemId}` =>
    `v3.namespace.nav.${id}`
  const kernelItem = (id: 'overview' | 'sources' | 'docs' | 'search'): SidebarItem => ({
    id,
    labelKey: labelKey(id),
    path: kernelPath(id),
  })
  const canUsePlugins = !pluginsFailed && plugins !== undefined
  const pluginEnabled = (key: string) => canUsePlugins && isPluginEnabled(plugins, key)
  const pluginItem = (id: SidebarItemId, entry: Parameters<typeof pluginEntryPath>[1]): SidebarItem => ({
    id,
    labelKey: labelKey(id),
    path: pluginEntryPath(namespaceId, entry),
  })

  const workbench: SidebarItem[] = [
    kernelItem('overview'),
    kernelItem('sources'),
    kernelItem('docs'),
  ]
  if (pluginEnabled('source.database')) {
    workbench.push(pluginItem('database', 'database'))
  }
  if (pluginEnabled('document.qa')) {
    workbench.push(pluginItem('qa', 'qa'))
  }
  workbench.push(kernelItem('search'))
  if (pluginEnabled('processing.workflow')) {
    workbench.push(pluginItem('workflows', 'workflows'))
  }

  const capabilities: SidebarItem[] = []
  if (isAdmin && pluginEnabled('document.tags')) {
    capabilities.push(pluginItem('tags', 'tags'))
  }
  if (isAdmin && pluginEnabled('retrieval.lexicon')) {
    capabilities.push(pluginItem('lexicon', 'lexicon'))
  }
  if (pluginEnabled('semantic.graph')) {
    capabilities.push(pluginItem('graph', 'graph'))
  }
  if (pluginEnabled('document.excel')) {
    capabilities.push(pluginItem('excel', 'excel'))
  }

  const management: SidebarItem[] = [
    {
      id: 'capabilities',
      labelKey: labelKey('capabilities'),
      path: kernelPath('capabilities'),
    },
    {
      id: 'chunks',
      labelKey: labelKey('chunks'),
      path: kernelPath('chunks'),
    },
  ]
  if (isAdmin) {
    management.push(
      {
        id: 'tasks',
        labelKey: labelKey('tasks'),
        path: kernelPath('tasks'),
      },
      {
        id: 'acl',
        labelKey: labelKey('acl'),
        path: kernelPath('acl'),
      },
      {
        id: 'settings',
        labelKey: labelKey('settings'),
        path: kernelPath('settings'),
      },
    )
  }

  return [
    {
      id: 'workbench',
      titleKey: 'v3.namespace.groups.workbench',
      items: workbench,
    },
    {
      id: 'capabilities',
      titleKey: 'v3.namespace.groups.capabilities',
      items: capabilities,
    },
    {
      id: 'management',
      titleKey: 'v3.namespace.groups.management',
      items: management,
    },
  ]
}

const ITEM_IDS: readonly SidebarItemId[] = [
  'overview',
  'sources',
  'docs',
  'search',
  'workflows',
  'database',
  'tags',
  'lexicon',
  'graph',
  'excel',
  'qa',
  'capabilities',
  'tasks',
  'chunks',
  'acl',
  'settings',
]

function isSidebarItemId(value: string): value is SidebarItemId {
  return (ITEM_IDS as readonly string[]).includes(value)
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function resolveNamespaceSwitch(input: {
  pathname: string
  search: string
  targetNamespaceId: string
  targetIsAdmin: boolean
  targetPlugins: readonly NamespacePluginResponse[] | undefined
  targetPluginsFailed: boolean
}): { to: string; fallbackFrom?: SidebarItemId } {
  const {
    pathname,
    search,
    targetNamespaceId,
    targetIsAdmin,
    targetPlugins,
    targetPluginsFailed,
  } = input
  const encodedTarget = encodeURIComponent(targetNamespaceId)
  const query = search === '' ? '' : search.startsWith('?') ? search : `?${search}`
  const match = /^\/namespaces\/([^/]+)(?:\/(.*))?$/.exec(pathname)
  const targetSections = sidebarSections({
    namespaceId: targetNamespaceId,
    isAdmin: targetIsAdmin,
    plugins: targetPlugins,
    pluginsFailed: targetPluginsFailed,
  })
  const visible = new Map<SidebarItemId, SidebarItem>()
  for (const section of targetSections) {
    for (const item of section.items) visible.set(item.id, item)
  }

  if (match === null) {
    return { to: `/namespaces/${encodedTarget}/overview${query}` }
  }

  const rawSuffix = match[2] ?? ''
  const [firstSegment = ''] = rawSuffix.split('/')
  const currentId = firstSegment === '' ? 'overview' : decodeSegment(firstSegment)
  if (!isSidebarItemId(currentId)) {
    return { to: `/namespaces/${encodedTarget}/overview${query}` }
  }

  const targetItem = visible.get(currentId)
  if (targetItem === undefined) {
    return {
      to: `/namespaces/${encodedTarget}/overview${query}`,
      fallbackFrom: currentId,
    }
  }
  if (rawSuffix === '') {
    return { to: `/namespaces/${encodedTarget}/overview${query}` }
  }
  return { to: `/namespaces/${encodedTarget}/${rawSuffix}${query}` }
}
