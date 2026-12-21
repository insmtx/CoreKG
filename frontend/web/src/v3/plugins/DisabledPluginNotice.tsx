import { Alert } from 'antd'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useNamespaceStore } from '../namespace/store'
import { getPluginCatalogEntry } from './catalog'

export interface DisabledPluginNoticeProps {
  namespaceId: string
  pluginKey: string
}

/** Persistent warning shown when a namespace plugin is disabled and data is read-only. */
export function DisabledPluginNotice({
  namespaceId,
  pluginKey,
}: DisabledPluginNoticeProps) {
  const { t } = useTranslation('pages')
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const isAdmin = namespaces.find((item) => item.id === namespaceId)?.is_admin === true
  const catalog = getPluginCatalogEntry(pluginKey)
  const name = catalog === undefined ? pluginKey : t(catalog.nameKey)
  const description = (
    <>
      {t('v3.namespace.pluginState.disabledReadOnly', { name })}
      {isAdmin && (
        <>
          {' '}
          <Link to={`/namespaces/${encodeURIComponent(namespaceId)}/capabilities`}>
            {t('v3.namespace.pluginState.goCapabilities')}
          </Link>
        </>
      )}
    </>
  )
  return <Alert type="warning" showIcon message={description} />
}
