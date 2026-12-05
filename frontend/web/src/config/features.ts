export type FeatureKey =
  | 'graph'
  | 'agents'
  | 'studios'
  | 'applications'
  | 'announcement'
  | 'projects'
  | 'embed'
  | 'orders'
  | 'purchase'
  | 'tags'
  | 'synonyms'
  | 'industryTerms'
  | 'accountBindings'
  | 'likes'
  | 'collections'
  | 'license'
  | 'cad'
  | 'fileQa'
  | 'profileEdit'
  | 'kbPermissions'
  | 'chunkEdit'
  | 'parseRetry'
  | 'wordCloud'
  | 'mindMap'
  | 'analysis'
  | 'createCompany'
  | 'globalPilot'
  | 'invite'
  | 'docs'
  | 'search'
  | 'qa'
  | 'excel'
  | 'db'
  | 'dbWrite'
  | 'settings'
  | 'models'
  | 'members'
  | 'apiKeys'
  | 'history'
  | 'feedback'
  | 'favorites'
  | 'polish'

/** Kept for callers that used the graph-product name. */
export type FeatureFlag = FeatureKey

/** Areas backed by V3 are on; product modules still awaiting a backend stay off. */
export const features: Record<FeatureKey, boolean> = {
  graph: true,
  agents: false,
  studios: false,
  applications: false,
  announcement: false,
  projects: false,
  embed: false,
  orders: false,
  purchase: false,
  tags: false,
  synonyms: false,
  industryTerms: false,
  accountBindings: false,
  likes: false,
  collections: false,
  license: false,
  cad: false,
  fileQa: false,
  profileEdit: false,
  kbPermissions: false,
  chunkEdit: false,
  parseRetry: false,
  wordCloud: false,
  mindMap: false,
  analysis: false,
  createCompany: false,
  globalPilot: false,
  invite: false,
  docs: true,
  search: true,
  qa: true,
  excel: true,
  db: true,
  dbWrite: false,
  settings: true,
  models: true,
  members: true,
  apiKeys: true,
  history: true,
  feedback: true,
  favorites: true,
  polish: false,
}

/** Deployment config.js may override any flag through `window.__FEATURES`. */
export function isEnabled(key: FeatureKey): boolean {
  return window.__FEATURES?.[key] ?? features[key]
}

/** Vite's `VITE_FEATURE_<NAME>` wins over the defaults when set. */
export function isFeatureEnabled(flag: FeatureFlag): boolean {
  const raw = import.meta.env[`VITE_FEATURE_${flag.toUpperCase()}`]
  if (raw === 'true' || raw === '1') return true
  if (raw === 'false' || raw === '0') return false
  return isEnabled(flag)
}

export const featureDefaults = features
