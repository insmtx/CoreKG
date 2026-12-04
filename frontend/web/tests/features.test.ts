import { afterEach, describe, expect, it, vi } from 'vitest'
import { isFeatureEnabled } from '../src/config/features'

describe('feature flags', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('enables a flag by default', () => {
    expect(isFeatureEnabled('graph')).toBe(true)
  })

  it('honours an explicit disable', () => {
    vi.stubEnv('VITE_FEATURE_GRAPH', 'false')
    expect(isFeatureEnabled('graph')).toBe(false)
  })
})
