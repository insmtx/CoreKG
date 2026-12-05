import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { features, isEnabled, isFeatureEnabled } from '../src/config/features'
import { FeatureGate } from '../src/v3/FeatureGate'

afterEach(() => {
  delete window.__FEATURES
  vi.unstubAllEnvs()
})

describe('feature flags', () => {
  it('opens graph now that its backend is merged', () => {
    expect(features.graph).toBe(true)
    expect(isEnabled('graph')).toBe(true)
    expect(isFeatureEnabled('graph')).toBe(true)
  })

  it('keeps backend-pending areas closed by default', () => {
    for (const key of [
      'agents',
      'studios',
      'applications',
      'orders',
      'purchase',
      'tags',
      'synonyms',
      'industryTerms',
      'accountBindings',
      'cad',
      'embed',
      'license',
      'globalPilot',
      'invite',
    ] as const) {
      expect(features[key]).toBe(false)
      expect(isEnabled(key)).toBe(false)
    }
  })

  it('keeps V3-backed areas open by default', () => {
    for (const key of [
      'docs',
      'search',
      'qa',
      'excel',
      'db',
      'settings',
      'models',
      'members',
      'apiKeys',
      'projects',
    ] as const) {
      expect(isEnabled(key)).toBe(true)
    }
  })

  it('lets the deployment override a flag in either direction', () => {
    window.__FEATURES = { graph: false, docs: false }

    expect(isEnabled('graph')).toBe(false)
    expect(isEnabled('docs')).toBe(false)
    expect(isEnabled('agents')).toBe(false)
  })

  it('honours the Vite environment override', () => {
    vi.stubEnv('VITE_FEATURE_GRAPH', 'false')
    expect(isFeatureEnabled('graph')).toBe(false)
    vi.stubEnv('VITE_FEATURE_AGENTS', 'true')
    expect(isFeatureEnabled('agents')).toBe(true)
  })

  it('renders the fallback page for a closed area and the page once open', () => {
    const page = createElement('div', null, 'agents-page')

    const closed = renderToStaticMarkup(
      createElement(FeatureGate, { feature: 'agents' }, page),
    )
    expect(closed).toContain('该功能将在后续版本开放')
    expect(closed).not.toContain('agents-page')

    window.__FEATURES = { agents: true }
    const open = renderToStaticMarkup(
      createElement(FeatureGate, { feature: 'agents' }, page),
    )
    expect(open).toContain('agents-page')
  })
})
