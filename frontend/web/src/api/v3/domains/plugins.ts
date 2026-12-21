import type { NamespacePluginResponse } from '@corekg/contracts'
import { rest } from '../client'

function pluginPath(namespaceId: string, key?: string): string {
  const base = `/v3/namespaces/${encodeURIComponent(namespaceId)}/plugins`
  return key === undefined ? base : `${base}/${encodeURIComponent(key)}`
}

export function listNamespacePlugins(
  namespaceId: string,
): Promise<{ items: NamespacePluginResponse[] }> {
  return rest('GET', pluginPath(namespaceId))
}

export function updateNamespacePlugin(
  namespaceId: string,
  key: string,
  input: { enabled?: boolean; config?: unknown },
): Promise<NamespacePluginResponse> {
  return rest('PUT', pluginPath(namespaceId, key), input)
}
