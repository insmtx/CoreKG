import type { ReactNode } from 'react'
import { isFeatureEnabled, type FeatureKey } from '@/config/features'

/** Keeps a closed route reachable but replaces the page with one message. */
export function FeatureGate({
  feature,
  flag,
  children,
  fallback,
}: {
  feature?: FeatureKey
  flag?: FeatureKey
  children: ReactNode
  fallback?: ReactNode
}) {
  const key = feature ?? flag
  if (key !== undefined && isFeatureEnabled(key)) {
    return <>{children}</>
  }
  return (
    fallback ?? (
      <div className='p-12 text-center text-[var(--color-text-tertiary)]'>该功能将在后续版本开放</div>
    )
  )
}
