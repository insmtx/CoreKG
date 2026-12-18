import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Outlet, useMatch } from 'react-router-dom'
import { Alert, Button, Drawer } from 'antd'
import { useTranslation } from 'react-i18next'
import { PimcoreShell } from '@/components/PimcoreShell'
import '@/components/PimcoreShell/style.css'
import { useNamespacePluginsStore } from '../namespace/plugins'
import { useNamespaceStore } from '../namespace/store'
import { CommandPalette } from './CommandPalette'
import { NamespaceSidebar } from './NamespaceSidebar'
import { TopBar } from './TopBar'

const COLLAPSED_KEY = 'corekg.namespace_sidebar_collapsed'

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

function writeCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? 'true' : 'false')
  } catch {
    // Storage may be unavailable; the layout still works in memory.
  }
}

function detectBreakpoint(width: number): 'wide' | 'medium' | 'narrow' {
  if (width >= 1200) return 'wide'
  if (width <= 768) return 'narrow'
  return 'medium'
}

export function V3Shell(): ReactNode {
  const { t } = useTranslation('pages')
  const nestedMatch = useMatch('/namespaces/:id/*')
  const rootMatch = useMatch('/namespaces/:id')
  const namespaceId = nestedMatch?.params.id ?? rootMatch?.params.id ?? ''
  const entry = useNamespacePluginsStore((state) =>
    namespaceId === '' ? undefined : state.entries[namespaceId],
  )
  const reloadPlugins = useNamespacePluginsStore((state) => state.reload)
  const [width, setWidth] = useState(() => window.innerWidth)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readCollapsed())
  const [overlayOpen, setOverlayOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const breakpoint = detectBreakpoint(width)

  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen((previous) => !previous)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    const state = useNamespaceStore.getState()
    if (!state.loaded) void state.load()
  }, [])

  useEffect(() => {
    if (namespaceId !== '') void useNamespacePluginsStore.getState().load(namespaceId)
  }, [namespaceId])

  useEffect(() => {
    setOverlayOpen(false)
    setDrawerOpen(false)
  }, [namespaceId])

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false)
    window.setTimeout(() => {
      document
        .querySelector<HTMLButtonElement>('[data-v3-menu-button]')
        ?.focus()
    }, 0)
  }, [])

  useEffect(() => {
    if (!drawerOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDrawer()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeDrawer, drawerOpen])

  useEffect(() => {
    if (!overlayOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOverlayOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [overlayOpen])

  function toggleSidebar() {
    if (breakpoint === 'medium') {
      setOverlayOpen((previous) => !previous)
      return
    }
    setSidebarCollapsed((previous) => {
      const next = !previous
      writeCollapsed(next)
      return next
    })
  }

  const showStaticSidebar = namespaceId !== '' && breakpoint !== 'narrow'
  const effectiveCollapsed = breakpoint === 'medium' ? !overlayOpen : sidebarCollapsed
  const sidebarWrapClass = [
    'v3-shell-sidebar-wrap',
    breakpoint === 'medium' ? 'is-medium' : '',
    effectiveCollapsed ? 'is-collapsed' : '',
    breakpoint === 'medium' && overlayOpen ? 'is-overlay' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const pluginError = entry?.error ?? null

  return (
    <>
      <PimcoreShell
        className={`v3-shell v3-shell--${breakpoint}`}
        sidebar={
          showStaticSidebar ? (
            <>
              <div className={sidebarWrapClass}>
                <NamespaceSidebar
                  namespaceId={namespaceId}
                  collapsed={effectiveCollapsed}
                  onToggleCollapse={toggleSidebar}
                  onNavigate={
                    breakpoint === 'medium' ? () => setOverlayOpen(false) : undefined
                  }
                />
              </div>
              {breakpoint === 'medium' && overlayOpen && (
                <button
                  type="button"
                  className="v3-shell-scrim"
                  aria-label={t('v3.namespace.shell.closeMenu')}
                  onClick={() => setOverlayOpen(false)}
                />
              )}
            </>
          ) : null
        }
        topbar={
          <TopBar
            onOpenMenu={() => setDrawerOpen(true)}
            onOpenPalette={() => setPaletteOpen(true)}
          />
        }
        banner={
          namespaceId !== '' && pluginError !== null ? (
            <div className="v3-shell-banner">
              <Alert
                type="error"
                showIcon
                message={t('v3.namespace.shell.pluginLoadError')}
                description={pluginError}
                action={
                  <Button
                    size="small"
                    autoInsertSpace={false}
                    onClick={() => void reloadPlugins(namespaceId)}
                  >
                    {t('v3.namespace.shell.retry')}
                  </Button>
                }
              />
            </div>
          ) : undefined
        }
      >
        <Outlet />
      </PimcoreShell>
      <Drawer
        open={drawerOpen}
        placement="left"
        width={280}
        onClose={closeDrawer}
        title={t('v3.namespace.shell.navLabel')}
        styles={{ body: { padding: 0 } }}
        destroyOnHidden
      >
        {namespaceId !== '' && (
          <NamespaceSidebar namespaceId={namespaceId} onNavigate={closeDrawer} />
        )}
      </Drawer>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  )
}
