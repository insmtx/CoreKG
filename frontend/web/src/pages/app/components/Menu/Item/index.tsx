import { FC, ReactNode } from 'react'
import { Tooltip } from 'antd'
import { cn } from '@/utils'

export type Item = {
  className?: string
  collapsed: boolean
  active: boolean
  icon: ReactNode
  iconActive?: ReactNode
  title: string
}
export const Item: FC<Item> = (props) => {
  const { collapsed, active, icon, iconActive, title, className } = props
  if (collapsed) {
    return (
      <Tooltip title={title} placement='right' arrow>
        <div
          className={cn(
            'h-10 w-10 rounded-md',
            'flex items-center justify-center',
            'transition-colors duration-150 ease-out',
            active
              ? 'bg-[var(--color-primary-bg)] text-[var(--color-primary)]'
              : 'bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-page)] hover:text-[var(--color-text-primary)]',
            className,
          )}
        >
          {active && iconActive ? iconActive : icon}
        </div>
      </Tooltip>
    )
  }
  return (
    <div
      className={cn(
        'w-50 h-10 rounded-md pl-3 pr-2',
        'flex items-center gap-3',
        'font-medium transition-colors duration-150 ease-out',
        active
          ? 'bg-[var(--color-primary-bg)] text-[var(--color-primary)]'
          : 'bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-page)] hover:text-[var(--color-text-primary)]',
      )}
    >
      {active && iconActive ? iconActive : icon}
      {title}
    </div>
  )
}
