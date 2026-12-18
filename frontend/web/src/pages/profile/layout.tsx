import { useNavigate, Outlet } from 'react-router-dom'
import { Breadcrumb } from 'antd'
import { useTranslation } from 'react-i18next'
import SeparatorIcon from './images/separator.svg?react'
import styles from './styles.module.scss'

export default function ProfileLayout() {
  const navigate = useNavigate()
  const { t } = useTranslation('pages')

  return (
    <div className='w-full h-full'>
      {/* 页面面包屑 */}
      <div className='w-full h-12 bg-[var(--color-bg-surface)] flex items-center px-5 pt-[2px] border-b border-[var(--color-border)]'>
        <Breadcrumb
          className={styles.layoutHeader}
          separator={<SeparatorIcon />}
          items={[
            {
              title: (
                <button
                  type='button'
                  className='text-sm cursor-pointer hover:text-[var(--color-primary)] font-medium text-[var(--color-text-primary)] bg-transparent border-0 p-0'
                  onClick={() => {
                    navigate(`/`)
                  }}
                >
                  {t('app.sidebar.project')}
                </button>
              ),
            },
            {
              title: (
                <span className='cursor-pointer text-sm font-medium text-[var(--color-text-primary)]'>
                  {t('app.sidebar.personalCenter')}
                </span>
              ),
            },
          ]}
        />
      </div>
      <Outlet />
    </div>
  )
}
