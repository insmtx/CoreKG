import { forwardRef, ButtonHTMLAttributes, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon } from 'tdesign-icons-react'
import { cn } from '@/utils'
import KnowledgeIcon from './images/KnowledgeIcon.svg?react'

export type KnowledgeStatus = Style & {
  title?: ReactNode
  active?: boolean
  defaultTitle?: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>
/**
 * 展示选择知识的状态 可以配合popover弹出知识选择器等
 */
export const KnowledgeStatus = forwardRef<
  HTMLButtonElement,
  KnowledgeStatus
>((props, ref) => {
    const { title, active, defaultTitle, className, style, ...rest } = props
    const { t: tC } = useTranslation('common')

    return (
      <button
        ref={ref}
        type='button'
        {...rest}
        className={cn(
          ' cursor-pointer border border-[var(--color-border)] rounded-full bg-[var(--color-bg-page)]',
          'text-[13px] text-[var(--color-text-tertiary)]',
          'py-1 px-3 flex items-center gap-1 font-[500]',
          {
            'bg-[var(--color-primary-bg)] text-[var(--color-primary)] font-[500] border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]': active,
          },
          className,
        )}
        style={style}
      >
        <KnowledgeIcon />
        {active ? title : defaultTitle || tC('model.selectKnowledge')}
        <ChevronDownIcon />
      </button>
    )
  },
)
