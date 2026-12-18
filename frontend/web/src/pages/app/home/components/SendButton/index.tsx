import { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/utils'
import SendIcon from '../../images/send.svg'

interface SendButtonProps {
  active?: boolean
  onClick?: () => void
  className?: string
}

export const SendButton: FC<SendButtonProps> = ({
  active = false,
  onClick,
  className,
}) => {
  const { t } = useTranslation('common')
  return (
    <button
      type='button'
      aria-label={t('button.send')}
      className={cn(
        'w-[24px] h-[24px] rounded flex items-center justify-center cursor-pointer transition-colors',
        active ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-border)]',
        className,
      )}
      onClick={onClick}
    >
      <div className='relative w-4 h-4 flex items-center justify-center'>
        <img src={SendIcon} alt='' />
      </div>
    </button>
  )
}
