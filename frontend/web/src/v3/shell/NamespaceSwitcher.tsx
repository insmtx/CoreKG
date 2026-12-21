import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { App, Button, Input, Popover, Space, Typography } from 'antd'
import { DownOutlined, PlusOutlined, SwapOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import type { NamespaceResponse } from '@corekg/contracts'
import { useNamespacePluginsStore } from '../namespace/plugins'
import { useNamespaceStore } from '../namespace/store'
import { CreateNamespaceModal } from './CreateNamespaceModal'
import { resolveNamespaceSwitch } from './navigation'

const RECENT_KEY = 'corekg.recent_namespaces'
const MAX_RECENT = 5

function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    if (raw === null) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, MAX_RECENT)
      : []
  } catch {
    return []
  }
}

function writeRecent(ids: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids.slice(0, MAX_RECENT)))
  } catch {
    // Storage may be unavailable; recents are only a convenience.
  }
}

export function NamespaceSwitcher(): ReactNode {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const navigate = useNavigate()
  const location = useLocation()
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentId = useNamespaceStore((state) => state.currentId)
  const loaded = useNamespaceStore((state) => state.loaded)
  const loadNamespaces = useNamespaceStore((state) => state.load)
  const setCurrent = useNamespaceStore((state) => state.setCurrent)
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const [open, setOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecent())

  useEffect(() => {
    if (!loaded) void loadNamespaces()
  }, [loadNamespaces, loaded])

  useEffect(() => {
    if (currentId === null) return
    setRecentIds((previous) => {
      if (previous[0] === currentId) return previous
      const next = [currentId, ...previous.filter((id) => id !== currentId)].slice(
        0,
        MAX_RECENT,
      )
      writeRecent(next)
      return next
    })
  }, [currentId])

  const current = namespaces.find((item) => item.id === currentId)
  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase()
    const recentIndex = new Map(recentIds.map((id, index) => [id, index]))
    return namespaces
      .filter((item) => needle === '' || item.name.toLowerCase().includes(needle))
      .slice()
      .sort((left, right) => {
        const leftIndex = recentIndex.get(left.id) ?? Number.MAX_SAFE_INTEGER
        const rightIndex = recentIndex.get(right.id) ?? Number.MAX_SAFE_INTEGER
        return leftIndex - rightIndex
      })
  }, [keyword, namespaces, recentIds])

  async function selectNamespace(target: NamespaceResponse) {
    setOpen(false)
    if (target.id === currentId) return
    setCurrent(target.id)
    const match = /^\/namespaces\/[^/]+(?:\/|$)/.exec(location.pathname)
    if (match === null) return
    await loadPlugins(target.id)
    const entry = useNamespacePluginsStore.getState().entries[target.id]
    const failed = entry?.error !== null && entry?.error !== undefined
    const result = resolveNamespaceSwitch({
      pathname: location.pathname,
      search: location.search,
      targetNamespaceId: target.id,
      targetIsAdmin: target.is_admin,
      targetPlugins: failed || entry === undefined ? undefined : entry.items,
      targetPluginsFailed: failed,
    })
    if (result.fallbackFrom !== undefined) {
      message.info(
        t('v3.namespace.switcher.fallback', {
          name: target.name,
          section: t(`v3.namespace.nav.${result.fallbackFrom}`),
        }),
      )
    }
    navigate(result.to)
  }

  function handleCreated(created: NamespaceResponse) {
    setCreateOpen(false)
    setCurrent(created.id)
    navigate(`/namespaces/${encodeURIComponent(created.id)}/overview`)
  }

  const content = (
    <div className="v3-namespace-switcher-panel">
      <Input
        aria-label={t('v3.namespace.switcher.searchPlaceholder')}
        placeholder={t('v3.namespace.switcher.searchPlaceholder')}
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        allowClear
      />
      <div className="v3-namespace-switcher-list">
        {filtered.length === 0 ? (
          <Typography.Text type="secondary">
            {t('v3.namespace.switcher.noResults')}
          </Typography.Text>
        ) : (
          filtered.map((item) => (
            <Button
              key={item.id}
              type={item.id === currentId ? 'primary' : 'text'}
              block
              onClick={() => void selectNamespace(item)}
            >
              {item.name}
            </Button>
          ))
        )}
      </div>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Link to="/namespaces" onClick={() => setOpen(false)}>
          {t('v3.namespace.switcher.viewAll')}
        </Link>
        <Button
          icon={<PlusOutlined />}
          block
          onClick={() => {
            setOpen(false)
            setCreateOpen(true)
          }}
        >
          {t('v3.namespace.switcher.create')}
        </Button>
      </Space>
    </div>
  )

  return (
    <>
      <Popover
        trigger="click"
        placement="bottomLeft"
        open={open}
        onOpenChange={setOpen}
        content={content}
      >
        <Button
          className="v3-namespace-switcher-trigger"
          aria-label={t('v3.namespace.switcher.triggerLabel')}
          block
        >
          <SwapOutlined aria-hidden />
          <span className="v3-namespace-switcher-name">
            {current?.name ?? t('v3.namespace.switcher.title')}
          </span>
          <DownOutlined aria-hidden />
        </Button>
      </Popover>
      <CreateNamespaceModal
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />
    </>
  )
}
