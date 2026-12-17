import { useEffect, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Descriptions,
  Drawer,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd'
import type { NamespacePluginResponse } from '@corekg/contracts'
import { PageState } from '../../components/PageState'
import { SchemaForm } from '../../components/SchemaForm'
import {
  initialSchemaValue,
  schemaHasUnsupported,
  validateSchemaValue,
} from '../../components/schemaForm'
import {
  getPluginCatalogEntry,
  PLUGIN_CATALOG,
  PLUGIN_GROUPS,
  pluginEntryPath,
  type PluginEntry,
} from '../../plugins/catalog'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import { useTranslation } from 'react-i18next'

const ENTRY_LABEL_KEYS: Record<
  PluginEntry,
  | 'v3.namespace.nav.tags'
  | 'v3.namespace.nav.lexicon'
  | 'v3.namespace.nav.qa'
  | 'v3.namespace.nav.excel'
  | 'v3.namespace.nav.graph'
  | 'v3.namespace.nav.workflows'
  | 'v3.namespace.nav.database'
> = {
  tags: 'v3.namespace.nav.tags',
  lexicon: 'v3.namespace.nav.lexicon',
  qa: 'v3.namespace.nav.qa',
  excel: 'v3.namespace.nav.excel',
  graph: 'v3.namespace.nav.graph',
  workflows: 'v3.namespace.nav.workflows',
  database: 'v3.namespace.nav.database',
}

const ENTRY_VALUES = Object.keys(ENTRY_LABEL_KEYS) as PluginEntry[]

function isPluginEntry(value: string | undefined): value is PluginEntry {
  return value !== undefined && ENTRY_VALUES.includes(value as PluginEntry)
}

function entryOf(plugin: NamespacePluginResponse): PluginEntry | undefined {
  const catalog = getPluginCatalogEntry(plugin.key)
  if (catalog?.entry !== undefined) return catalog.entry
  const uiEntry = plugin.ui?.entry
  return isPluginEntry(uiEntry) ? uiEntry : undefined
}

function canAccessEntry(entry: PluginEntry, isAdmin: boolean): boolean {
  return entry === 'tags' || entry === 'lexicon' ? isAdmin : true
}

function configDraftOf(plugin: NamespacePluginResponse): Record<string, unknown> {
  const draft = initialSchemaValue(plugin.config_schema)
  const config = plugin.config
  if (typeof config === 'object' && config !== null && !Array.isArray(config)) {
    const record = config as Record<string, unknown>
    for (const key of Object.keys(plugin.config_schema.properties)) {
      if (key in record) draft[key] = record[key]
    }
  }
  return draft
}

function hasConfig(config: unknown): boolean {
  if (config === undefined || config === null) return false
  return !(typeof config === 'object' && !Array.isArray(config) && Object.keys(config).length === 0)
}

interface PluginRowProps {
  plugin: NamespacePluginResponse
  name: string
  description: string
  isAdmin: boolean
  saving: boolean
  rowError: string | undefined
  namespaceId: string
  onToggle: (plugin: NamespacePluginResponse, next: boolean) => void
  onDetails: (key: string) => void
}

function PluginRow({
  plugin,
  name,
  description,
  isAdmin,
  saving,
  rowError,
  namespaceId,
  onToggle,
  onDetails,
}: PluginRowProps): ReactNode {
  const { t } = useTranslation('pages')
  const entry = entryOf(plugin)
  const canAccess = entry === undefined ? false : canAccessEntry(entry, isAdmin)
  const entryLink =
    entry !== undefined && canAccess ? pluginEntryPath(namespaceId, entry) : undefined
  const statusLabel = plugin.enabled
    ? t('v3.namespace.pluginState.enabled')
    : t('v3.namespace.pluginState.disabled')
  const toggleLabel = t('v3.namespace.capabilities.toggleAria', {
    action: t(
      plugin.enabled
        ? 'v3.namespace.capabilities.disableAction'
        : 'v3.namespace.capabilities.enableAction',
    ),
    name,
  })
  return (
    <li className="v3-capability-row" data-plugin-key={plugin.key}>
      <div className="v3-capability-row-main">
        <div className="v3-capability-info">
          <div className="v3-capability-title-line">
            <span className="v3-capability-name">{name}</span>
            <code className="v3-capability-key">{plugin.key}</code>
            <span className="v3-capability-version">v{plugin.version}</span>
          </div>
          {description !== '' && <p className="v3-capability-description">{description}</p>}
          {entryLink !== undefined && (
            <div className="v3-capability-links">
              {plugin.enabled ? (
                <Link to={entryLink}>{t('v3.namespace.capabilities.open')}</Link>
              ) : (
                <Link to={entryLink}>{t('v3.namespace.capabilities.readonlyData')}</Link>
              )}
            </div>
          )}
        </div>
        <div className="v3-capability-actions">
          <Tag color={plugin.enabled ? 'green' : 'default'}>{statusLabel}</Tag>
          <Button type="link" size="small" onClick={() => onDetails(plugin.key)}>
            {t('v3.namespace.capabilities.details')}
          </Button>
          {isAdmin && (
            <Switch
              checked={plugin.enabled}
              loading={saving}
              aria-label={toggleLabel}
              onChange={(next) => onToggle(plugin, next)}
            />
          )}
        </div>
      </div>
      {rowError !== undefined && (
        <Alert
          type="error"
          showIcon
          message={t('v3.namespace.capabilities.toggleError', { reason: rowError })}
          action={
            <Button size="small" onClick={() => onToggle(plugin, !plugin.enabled)}>
              {t('v3.namespace.capabilities.toggleRetry')}
            </Button>
          }
        />
      )}
    </li>
  )
}

export function CapabilitiesPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const namespacesLoaded = useNamespaceStore((state) => state.loaded)
  const entry = useNamespacePluginsStore((state) => state.entries[id])
  const load = useNamespacePluginsStore((state) => state.load)
  const reload = useNamespacePluginsStore((state) => state.reload)
  const toggle = useNamespacePluginsStore((state) => state.toggle)
  const saveConfig = useNamespacePluginsStore((state) => state.saveConfig)
  const [detailKey, setDetailKey] = useState<string | null>(null)
  const [editingConfig, setEditingConfig] = useState(false)
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>({})
  const [configErrors, setConfigErrors] = useState<Record<string, string>>({})
  const [configSaveError, setConfigSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (id === '') return
    if (entry === undefined || (!entry.loaded && !entry.loading)) {
      void load(id)
    }
  }, [entry, id, load])

  const isAdmin = namespace?.is_admin === true
  const selectedPlugin =
    detailKey === null ? undefined : entry?.items.find((item) => item.key === detailKey)

  useEffect(() => {
    setEditingConfig(false)
    setConfigErrors({})
    setConfigSaveError(null)
    setConfigDraft(selectedPlugin === undefined ? {} : configDraftOf(selectedPlugin))
  }, [selectedPlugin])

  async function handleToggle(plugin: NamespacePluginResponse, next: boolean): Promise<void> {
    const catalog = getPluginCatalogEntry(plugin.key)
    const name = catalog === undefined ? plugin.key : t(catalog.nameKey)
    const ok = await toggle(id, plugin.key, next)
    if (ok) {
      message.success(
        t(
          next
            ? 'v3.namespace.capabilities.enabledSuccess'
            : 'v3.namespace.capabilities.disabledSuccess',
          { name },
        ),
      )
    }
  }

  if (namespacesLoaded && namespace === undefined) {
    return <PageState kind="forbidden" message={t('v3.namespace.pages.overview.notFound')} />
  }
  if (entry === undefined || (!entry.loaded && entry.loading)) {
    return <PageState kind="loading" />
  }
  if (entry.error !== null) {
    return (
      <PageState
        kind="error"
        message={t('v3.namespace.capabilities.loadError', { reason: entry.error })}
        onRetry={() => void reload(id)}
      />
    )
  }
  if (entry.items.length === 0) {
    return <PageState kind="empty" title={t('v3.namespace.capabilities.empty')} />
  }

  const knownKeys = new Set(PLUGIN_CATALOG.map((item) => item.key))
  const groups = PLUGIN_GROUPS.map((group) => ({
    definition: group,
    rows: group.keys.flatMap((key) => {
      const plugin = entry.items.find((item) => item.key === key)
      return plugin === undefined
        ? []
        : [{ plugin, catalog: getPluginCatalogEntry(plugin.key) }]
    }),
  }))
  const unknown = entry.items.filter((item) => !knownKeys.has(item.key))
  if (unknown.length > 0) {
    const last = groups[groups.length - 1]
    if (last !== undefined) {
      last.rows.push(...unknown.map((plugin) => ({ plugin, catalog: undefined })))
    }
  }

  const selectedCatalog =
    selectedPlugin === undefined ? undefined : getPluginCatalogEntry(selectedPlugin.key)
  const selectedName =
    selectedPlugin === undefined
      ? ''
      : selectedCatalog === undefined
        ? selectedPlugin.key
        : t(selectedCatalog.nameKey)
  const selectedEntry = selectedPlugin === undefined ? undefined : entryOf(selectedPlugin)
  const selectedEntryLink =
    selectedPlugin !== undefined &&
    !selectedPlugin.enabled &&
    selectedEntry !== undefined &&
    canAccessEntry(selectedEntry, isAdmin)
      ? pluginEntryPath(id, selectedEntry)
      : undefined
  const selectedHasProperties =
    selectedPlugin !== undefined &&
    Object.keys(selectedPlugin.config_schema.properties).length > 0
  const selectedUnsupported =
    selectedPlugin !== undefined && schemaHasUnsupported(selectedPlugin.config_schema)
  const canEditConfig =
    selectedPlugin !== undefined &&
    isAdmin &&
    selectedHasProperties &&
    !selectedUnsupported
  const selectedConfigSaving =
    selectedPlugin !== undefined && entry.configSaving[selectedPlugin.key] === true

  async function handleSaveConfig(): Promise<void> {
    if (selectedPlugin === undefined) return
    const errors = validateSchemaValue(selectedPlugin.config_schema, configDraft)
    setConfigErrors(errors)
    if (Object.keys(errors).length > 0) return
    setConfigSaveError(null)
    const ok = await saveConfig(id, selectedPlugin.key, configDraft)
    if (ok) {
      message.success(t('v3.namespace.capabilities.detail.saved'))
      setEditingConfig(false)
      return
    }
    const reason =
      useNamespacePluginsStore.getState().entries[id]?.rowErrors[selectedPlugin.key] ?? ''
    setConfigSaveError(
      t('v3.namespace.capabilities.detail.saveError', { reason }),
    )
  }

  return (
    <div className="v3-page v3-capabilities-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3}>{t('v3.namespace.capabilities.title')}</Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.capabilities.subtitle')}</p>
        </div>
      </div>

      {!isAdmin && (
        <Alert type="info" showIcon message={t('v3.namespace.capabilities.readonlyNotice')} />
      )}

      {groups.map(({ definition, rows }) => {
        const enabled = rows.filter(({ plugin }) => plugin.enabled).length
        if (rows.length === 0) return null
        return (
          <section className="v3-capability-group" key={definition.id}>
            <div className="v3-capability-group-head">
              <Typography.Title level={4} className="v3-capability-group-title">
                {t(definition.titleKey)}
              </Typography.Title>
              <Typography.Text className="v3-capability-count">
                {t('v3.namespace.capabilities.enabledCount', {
                  enabled,
                  total: rows.length,
                })}
              </Typography.Text>
            </div>
            <ul className="v3-capability-list">
              {rows.map(({ plugin, catalog }) => (
                <PluginRow
                  key={plugin.key}
                  plugin={plugin}
                  name={catalog === undefined ? plugin.key : t(catalog.nameKey)}
                  description={catalog === undefined ? '' : t(catalog.descriptionKey)}
                  isAdmin={isAdmin}
                  saving={entry.saving[plugin.key] === true}
                  rowError={entry.rowErrors[plugin.key]}
                  namespaceId={id}
                  onToggle={(target, next) => void handleToggle(target, next)}
                  onDetails={(key) => setDetailKey(key)}
                />
              ))}
            </ul>
          </section>
        )
      })}

      <Drawer
        title={t('v3.namespace.capabilities.detail.title')}
        open={selectedPlugin !== undefined}
        onClose={() => setDetailKey(null)}
        width={440}
        destroyOnHidden
      >
        {selectedPlugin !== undefined && editingConfig && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <SchemaForm
              schema={selectedPlugin.config_schema}
              value={configDraft}
              onChange={setConfigDraft}
              errors={configErrors}
              disabled={selectedConfigSaving}
            />
            {configSaveError !== null && (
              <Alert type="error" showIcon message={configSaveError} />
            )}
            <Space>
              <Button
                type="primary"
                loading={selectedConfigSaving}
                onClick={() => void handleSaveConfig()}
              >
                {t('v3.namespace.capabilities.detail.save')}
              </Button>
              <Button
                disabled={selectedConfigSaving}
                onClick={() => {
                  setEditingConfig(false)
                  setConfigErrors({})
                  setConfigSaveError(null)
                  setConfigDraft(configDraftOf(selectedPlugin))
                }}
              >
                {t('v3.namespace.capabilities.detail.cancel')}
              </Button>
            </Space>
          </div>
        )}
        {selectedPlugin !== undefined && !editingConfig && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Descriptions bordered column={1} size="small">
              <Descriptions.Item label={t('v3.namespace.capabilities.detail.name')}>
                {selectedName}
              </Descriptions.Item>
              <Descriptions.Item label={t('v3.namespace.capabilities.detail.key')}>
                <code>{selectedPlugin.key}</code>
              </Descriptions.Item>
              <Descriptions.Item label={t('v3.namespace.capabilities.detail.version')}>
                {selectedPlugin.version}
              </Descriptions.Item>
              <Descriptions.Item label={t('v3.namespace.capabilities.detail.kinds')}>
                {selectedPlugin.kinds.join(', ')}
              </Descriptions.Item>
              <Descriptions.Item label={t('v3.namespace.capabilities.detail.resourceTypes')}>
                {selectedPlugin.resource_types.length === 0
                  ? t('v3.namespace.capabilities.detail.noResourceTypes')
                  : selectedPlugin.resource_types.join(', ')}
              </Descriptions.Item>
              <Descriptions.Item label={t('v3.namespace.capabilities.detail.config')}>
                {hasConfig(selectedPlugin.config) ? (
                  <pre className="v3-capability-config">
                    {JSON.stringify(selectedPlugin.config, null, 2)}
                  </pre>
                ) : (
                  t('v3.namespace.capabilities.detail.noConfig')
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('v3.namespace.capabilities.detail.entry')}>
                {selectedEntry === undefined ? (
                  t('v3.namespace.capabilities.detail.noEntry')
                ) : (
                  <div className="v3-capability-links">
                    <span>{t(ENTRY_LABEL_KEYS[selectedEntry])}</span>
                    {selectedEntryLink !== undefined && (
                      <Link to={selectedEntryLink}>
                        {t('v3.namespace.capabilities.readonlyData')}
                      </Link>
                    )}
                  </div>
                )}
              </Descriptions.Item>
            </Descriptions>
            {!isAdmin && selectedHasProperties && (
              <Alert
                type="info"
                showIcon
                message={t('v3.namespace.capabilities.detail.readonlyHint')}
              />
            )}
            {selectedUnsupported && (
              <Alert
                type="warning"
                showIcon
                message={t('v3.namespace.common.unsupportedField')}
              />
            )}
            {canEditConfig && (
              <Button
                onClick={() => {
                  setConfigErrors({})
                  setConfigSaveError(null)
                  setConfigDraft(configDraftOf(selectedPlugin))
                  setEditingConfig(true)
                }}
              >
                {t('v3.namespace.capabilities.detail.editConfig')}
              </Button>
            )}
          </div>
        )}
      </Drawer>
    </div>
  )
}
