import { FC } from 'react'
import { Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { cn } from '@/utils'
import { ResultType } from '..'
import { ResultIcon } from '../ResultIcon'

export const TypeBtn: FC<{
  onClick: () => void
  type: ResultType | 'all'
  active: boolean
  total: number
}> = (props) => {
  const { onClick, type, active, total } = props
  const { t } = useTranslation('pages')
  const label = t(`project.searchResultType.${type}`)
  return (
    <button
      type='button'
      aria-pressed={active}
      className={cn(
        'border border-[var(--color-border)] rounded-2xl cursor-pointer overflow-hidden',
        'flex-shrink-0 p-2.5 w-33 flex flex-col items-start text-left',
        { 'bg-[var(--color-bg-page)]': active },
      )}
      onClick={onClick}
    >
      <ResultIcon type={type} />
      <Typography.Paragraph
        className='m-0 mt-2.5 mb-1 w-full'
        ellipsis={{ rows: 1, tooltip: label }}
      >
        {label}
      </Typography.Paragraph>
      <span className='text-[var(--color-text-tertiary)]'>{total}</span>
    </button>
  )
}
