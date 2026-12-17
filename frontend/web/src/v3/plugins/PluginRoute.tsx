import { useEffect, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Alert, Button, Skeleton, Space } from 'antd'
import { useTranslation } from 'react-i18next'
import { PageState } from '../components/PageState'
import { space } from '../design/tokens'
import { useNamespacePluginsStore } from '../namespace/plugins'
import { useNamespaceStore } from '../namespace/store'
import { getPluginCatalogEntry } from './catalog'

function AlignSpinner() {
  return <PageState kind="loading" rows={3} />
}

export function PluginDisabledPage({
  namespaceId,
  pluginKey,
}: {
  namespaceId: string
  pluginKey: string
}) {
  const { t } = useTranslation('pages')
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const isAdmin = namespaces.find((item) => item.id === namespaceId)?.is_admin === true
  const catalog = getPluginCatalogEntry(pluginKey)
  const name = catalog === undefined ? pluginKey : t(catalog.nameKey)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <Alert
        type="warning"
        showIcon
        message={t('v3.namespace.pluginState.disabledReadOnly', { name })}
      />
      {isAdmin && (
        <Space>
          <Link to={`/namespaces/${encodeURIComponent(namespaceId)}/capabilities`}>
            <Button>{t('v3.namespace.pluginState.goCapabilities')}</Button>
          </Link>
        </Space>
      )}
    </div>
  )
}

export function PluginRoute({
  pluginKey,
  allowDisabled = false,
  children,
}: {
  pluginKey: string
  allowDisabled?: boolean
  children: ReactNode
}) {
  const { id = '' } = useParams<{ id: string }>()
  const entry = useNamespacePluginsStore((state) => state.entries[id])
  const load = useNamespacePluginsStore((state) => state.load)
  const reload = useNamespacePluginsStore((state) => state.reload)

  useEffect(() => {
    if (id === '') return
    if (entry === undefined || (!entry.loaded && !entry.loading)) {
      void load(id)
    }
  }, [entry, id, load])

  if (id === '') return <AlignSpinner />
  if (entry === undefined || (!entry.loaded && entry.loading)) {
    return <AlignSpinner />
  }
  if (entry.error !== null) {
    return (
      <PageState
        kind="error"
        message={entry.error}
        onRetry={() => void reload(id)}
      />
    )
  }
  const plugin = entry.items.find((item) => item.key === pluginKey)
  if (!allowDisabled && (plugin === undefined || !plugin.enabled)) {
    return <PluginDisabledPage namespaceId={id} pluginKey={pluginKey} />
  }
  return <>{children}</>
}
