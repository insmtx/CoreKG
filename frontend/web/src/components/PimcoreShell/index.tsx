import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { Tooltip } from 'antd'
import { MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons'

export interface PimcoreNavItem {
  key: string
  label: string
  icon?: ReactNode
  to?: string
  active?: boolean
  end?: boolean
  onClick?: () => void
}

export interface PimcoreNavSection {
  id: string
  title?: string
  items: PimcoreNavItem[]
}

export interface PimcoreShellProps {
  sidebar: ReactNode
  topbar?: ReactNode
  banner?: ReactNode
  children: ReactNode
  className?: string
}

export function PimcoreShell({
  sidebar,
  topbar,
  banner,
  children,
  className,
}: PimcoreShellProps): ReactNode {
  return (
    <div className={className ? `pimcore-shell ${className}` : 'pimcore-shell'}>
      {sidebar}
      <div className="pimcore-shell-main">
        {topbar}
        {banner}
        <main className="pimcore-shell-content">{children}</main>
      </div>
    </div>
  )
}

export function PimcoreTopbar({
  left,
  right,
}: {
  left?: ReactNode
  right?: ReactNode
}): ReactNode {
  return (
    <header className="pimcore-topbar">
      <div className="pimcore-topbar-left">{left}</div>
      <div className="pimcore-topbar-right">{right}</div>
    </header>
  )
}

export interface PimcoreSidebarProps {
  header?: ReactNode
  sections: PimcoreNavSection[]
  footer?: ReactNode
  collapsed?: boolean
  onToggleCollapse?: () => void
  collapseLabel?: string
  expandLabel?: string
  onNavigate?: () => void
  ariaLabel: string
  children?: ReactNode
}

export function PimcoreSidebar({
  header,
  sections,
  footer,
  collapsed = false,
  onToggleCollapse,
  collapseLabel = 'Collapse',
  expandLabel = 'Expand',
  onNavigate,
  ariaLabel,
  children,
}: PimcoreSidebarProps): ReactNode {
  const toggleLabel = collapsed ? expandLabel : collapseLabel

  function handleItemClick(item: PimcoreNavItem) {
    onNavigate?.()
    item.onClick?.()
  }

  return (
    <aside
      className={collapsed ? 'pimcore-sidebar is-collapsed' : 'pimcore-sidebar'}
    >
      {header !== undefined && (
        <div className="pimcore-sidebar-header">{header}</div>
      )}
      <nav aria-label={ariaLabel} className="pimcore-sidebar-nav">
        {sections.map((section) => (
          <div key={section.id} className="pimcore-sidebar-section">
            {section.title !== undefined && (
              <h2 className="pimcore-sidebar-section-title">{section.title}</h2>
            )}
            <div className="pimcore-sidebar-items">
              {section.items.map((item) => {
                const className = `pimcore-nav-item${item.active ? ' is-active' : ''}`
                const content = (
                  <>
                    {item.icon !== undefined && (
                      <span className="pimcore-nav-item-icon" aria-hidden>
                        {item.icon}
                      </span>
                    )}
                    <span className="pimcore-nav-item-label">{item.label}</span>
                  </>
                )
                const control =
                  item.to !== undefined ? (
                    <NavLink
                      key={item.key}
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) =>
                        isActive || item.active
                          ? 'pimcore-nav-item is-active'
                          : 'pimcore-nav-item'
                      }
                      aria-label={collapsed ? item.label : undefined}
                      onClick={() => handleItemClick(item)}
                    >
                      {content}
                    </NavLink>
                  ) : (
                    <button
                      key={item.key}
                      type="button"
                      className={className}
                      aria-label={collapsed ? item.label : undefined}
                      onClick={() => handleItemClick(item)}
                    >
                      {content}
                    </button>
                  )
                return collapsed ? (
                  <Tooltip key={item.key} title={item.label} placement="right">
                    {control}
                  </Tooltip>
                ) : (
                  control
                )
              })}
            </div>
          </div>
        ))}
        {children}
      </nav>
      {onToggleCollapse !== undefined && (
        <Tooltip title={toggleLabel} placement="right">
          <button
            type="button"
            className="pimcore-nav-item pimcore-sidebar-toggle"
            aria-label={toggleLabel}
            onClick={onToggleCollapse}
          >
            <span className="pimcore-nav-item-icon" aria-hidden>
              {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            </span>
            <span className="pimcore-nav-item-label">{toggleLabel}</span>
          </button>
        </Tooltip>
      )}
      {footer !== undefined && (
        <div className="pimcore-sidebar-footer">{footer}</div>
      )}
    </aside>
  )
}
