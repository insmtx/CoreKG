import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useMatch, useNavigate } from 'react-router-dom'
import { Input, Modal, Typography } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { useNamespacePluginsStore } from '../namespace/plugins'
import { useNamespaceStore } from '../namespace/store'
import { sidebarSections } from './navigation'

interface PaletteItem {
  key: string
  label: string
  path: string
}

export function CommandPalette(props: { open: boolean; onClose: () => void }): ReactNode {
  const { open, onClose } = props
  const { t } = useTranslation('pages')
  const navigate = useNavigate()
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentId = useNamespaceStore((state) => state.currentId)
  const nestedMatch = useMatch('/namespaces/:id/*')
  const rootMatch = useMatch('/namespaces/:id')
  const routeNamespaceId = nestedMatch?.params.id ?? rootMatch?.params.id ?? ''
  const namespaceId = routeNamespaceId !== '' ? routeNamespaceId : (currentId ?? '')
  const entry = useNamespacePluginsStore((state) =>
    namespaceId === '' ? undefined : state.entries[namespaceId],
  )
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const [keyword, setKeyword] = useState('')

  useEffect(() => {
    if (open) setKeyword('')
  }, [open])

  useEffect(() => {
    if (!open || namespaceId === '') return
    if (entry === undefined || (!entry.loaded && !entry.loading)) {
      void loadPlugins(namespaceId)
    }
  }, [entry, loadPlugins, namespaceId, open])

  const pageItems = useMemo<PaletteItem[]>(() => {
    if (namespaceId === '') return []
    const isAdmin =
      namespaces.find((item) => item.id === namespaceId)?.is_admin === true
    const pluginsFailed = entry?.error !== null && entry?.error !== undefined
    const sections = sidebarSections({
      namespaceId,
      isAdmin,
      plugins: entry?.loaded === true && !pluginsFailed ? entry.items : undefined,
      pluginsFailed,
    })
    return sections.flatMap((section) =>
      section.items.map((item) => ({
        key: `page:${item.id}`,
        label: t(item.labelKey),
        path: item.path,
      })),
    )
  }, [entry, namespaceId, namespaces, t])

  const namespaceItems = useMemo<PaletteItem[]>(
    () =>
      namespaces.map((item) => ({
        key: `namespace:${item.id}`,
        label: item.name,
        path: `/namespaces/${encodeURIComponent(item.id)}/overview`,
      })),
    [namespaces],
  )

  const needle = keyword.trim().toLowerCase()
  const filteredPages = pageItems.filter(
    (item) => needle === '' || item.label.toLowerCase().includes(needle),
  )
  const filteredNamespaces = namespaceItems.filter(
    (item) => needle === '' || item.label.toLowerCase().includes(needle),
  )
  const empty = filteredPages.length === 0 && filteredNamespaces.length === 0

  function close() {
    setKeyword('')
    onClose()
  }

  function go(path: string) {
    close()
    navigate(path)
  }

  function renderGroup(title: string, items: PaletteItem[]) {
    if (items.length === 0) return null
    return (
      <div className="v3-command-group">
        <Typography.Text strong className="v3-command-group-title">
          {title}
        </Typography.Text>
        <div className="v3-command-items">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              className="v3-command-item"
              onClick={() => go(item.path)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    <Modal
      open={open}
      onCancel={close}
      footer={null}
      title={t('v3.namespace.palette.title')}
      destroyOnHidden
      width={520}
    >
      <Input
        autoFocus
        aria-label={t('v3.namespace.palette.inputLabel')}
        placeholder={t('v3.namespace.palette.placeholder')}
        prefix={<SearchOutlined />}
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        allowClear
      />
      <div className="v3-command-list">
        {empty ? (
          <Typography.Text type="secondary">
            {t('v3.namespace.palette.empty')}
          </Typography.Text>
        ) : (
          <>
            {renderGroup(t('v3.namespace.palette.sections'), filteredPages)}
            {renderGroup(t('v3.namespace.palette.namespaces'), filteredNamespaces)}
          </>
        )}
      </div>
    </Modal>
  )
}
