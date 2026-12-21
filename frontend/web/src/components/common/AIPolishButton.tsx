import { Spin } from 'antd'
import { LoadingOutlined, HighlightOutlined } from '@ant-design/icons'
import { cn } from '@/utils'

interface AIPolishButtonProps {
  disabled: boolean
  loading: boolean
  onClick: () => void
  className?: string
}

export const AIPolishButton = ({
  disabled,
  loading,
  onClick,
  className,
}: AIPolishButtonProps) => {
  const isDisabledOrLoading = disabled || loading

  return (
    <button
      type='button'
      className={cn(
        'cursor-pointer border rounded-full',
        'text-[13px]',
        'py-1 px-3 flex items-center gap-1 font-[500]',
        'transition-colors',
        // 激活状态（紫色）
        !isDisabledOrLoading &&
          'bg-[var(--color-primary-bg)] text-[var(--color-primary)] border-[var(--color-primary)] hover:bg-[var(--color-primary-bg)] hover:text-[var(--color-primary-hover)]',
        // 禁用状态（灰色）
        isDisabledOrLoading &&
          'bg-[var(--color-bg-page)] text-[var(--color-text-tertiary)] border-[var(--color-border)] cursor-not-allowed opacity-60',
        className,
      )}
      onClick={() => {
        if (!isDisabledOrLoading) {
          onClick()
        }
      }}
    >
      {loading ? (
        <Spin
          indicator={<LoadingOutlined spin />}
          size='small'
          className='w-[15.368px] h-[15.368px]'
        />
      ) : (
        <HighlightOutlined
          className='w-[15.368px] h-[15.368px]'
          style={{ color: 'currentColor' }}
        />
      )}
      <span>AI润色</span>
    </button>
  )
}
