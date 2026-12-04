/** V3 feature switches. Defaults are on; override with `VITE_FEATURE_<NAME>=false`. */
export type FeatureFlag = 'graph'

const DEFAULTS: Record<FeatureFlag, boolean> = {
  graph: true,
}

export function isFeatureEnabled(flag: FeatureFlag): boolean {
  const raw = import.meta.env[`VITE_FEATURE_${flag.toUpperCase()}`]
  if (raw === undefined || raw === '') {
    return DEFAULTS[flag]
  }
  return raw === 'true' || raw === '1'
}

export const featureDefaults = DEFAULTS
