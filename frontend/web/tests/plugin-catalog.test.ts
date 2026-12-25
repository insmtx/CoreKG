import { describe, expect, it } from 'vitest'
import zhPages from '../src/locales/zh-CN/pages.json'
import enPages from '../src/locales/en-US/pages.json'
import zhTWPages from '../src/locales/zh-TW/pages.json'
import frFRPages from '../src/locales/fr-FR/pages.json'
import {
  PLUGIN_CATALOG,
  PLUGIN_GROUPS,
  getPluginCatalogEntry,
  pluginEntryPath,
} from '../src/v3/plugins/catalog'

function valueAt(root: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((current, segment) => {
    if (typeof current !== 'object' || current === null) return undefined
    return (current as Record<string, unknown>)[segment]
  }, root)
}

const REMOVED_PLUGIN_KEYS = [
  'processing.workflow',
  'transform.multimodal',
  'transform.asr',
  'chunker.v1',
  'chunker.v2',
  'chunker.v3',
  'chunker.heading-v1',
  'chunker.window-v1',
]

describe('built-in plugin catalog', () => {
  it('lists the 36 built-in plugins in three fixed groups', () => {
    expect(PLUGIN_GROUPS.map((group) => group.keys.length)).toEqual([10, 15, 11])
    expect(PLUGIN_GROUPS.map((group) => group.id)).toEqual([
      'source',
      'processing',
      'knowledge',
    ])
    const grouped = PLUGIN_GROUPS.flatMap((group) => [...group.keys])
    const catalogKeys = PLUGIN_CATALOG.map((entry) => entry.key)
    expect(catalogKeys).toHaveLength(36)
    expect(grouped).toEqual(catalogKeys)
    expect(new Set(catalogKeys).size).toBe(36)
  })

  it('drops the deleted pipeline plugin manifests but keeps remaining entries', () => {
    const catalogKeys = PLUGIN_CATALOG.map((entry) => entry.key)
    const grouped = PLUGIN_GROUPS.flatMap((group) => [...group.keys])
    for (const key of REMOVED_PLUGIN_KEYS) {
      expect(catalogKeys).not.toContain(key)
      expect(grouped).not.toContain(key)
      expect(getPluginCatalogEntry(key)).toBeUndefined()
    }
    expect(getPluginCatalogEntry('parser-router')).toBeDefined()
    expect(getPluginCatalogEntry('passage.index')).toBeDefined()
    expect(getPluginCatalogEntry('passage.publish')).toBeDefined()
    expect(pluginEntryPath('ns_1', 'workflows')).toBe('/namespaces/ns_1/workflows')
  })

  it('has non-empty zh-CN and en-US names and descriptions for every plugin', () => {
    for (const entry of PLUGIN_CATALOG) {
      for (const locale of [zhPages, enPages, zhTWPages, frFRPages]) {
        const name = valueAt(locale, entry.nameKey)
        const description = valueAt(locale, entry.descriptionKey)
        expect(typeof name === 'string' && name.trim().length > 0).toBe(true)
        expect(typeof description === 'string' && description.trim().length > 0).toBe(true)
      }
      expect(getPluginCatalogEntry(entry.key)).toEqual(entry)
    }
  })

  it('builds namespace-scoped entry paths', () => {
    expect(pluginEntryPath('ns_1', 'tags')).toBe('/namespaces/ns_1/tags')
    expect(pluginEntryPath('ns_1', 'docs')).toBe('/namespaces/ns_1/docs')
    expect(pluginEntryPath('ns_1', 'graph', '/detail?id=g1')).toBe(
      '/namespaces/ns_1/graph/detail?id=g1',
    )
    expect(pluginEntryPath('ns 1', 'database')).toBe('/namespaces/ns%201/database')
    expect(getPluginCatalogEntry('source.file')?.entry).toBe('docs')
  })
})
