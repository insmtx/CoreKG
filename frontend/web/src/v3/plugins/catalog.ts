export type PluginGroupId = 'source' | 'processing' | 'knowledge'

export type PluginEntry =
  | 'tags'
  | 'lexicon'
  | 'qa'
  | 'excel'
  | 'graph'
  | 'workflows'
  | 'database'

export interface PluginCatalogEntry {
  key: string
  group: PluginGroupId
  nameKey: string
  descriptionKey: string
  entry?: PluginEntry
}

export interface PluginGroupDefinition {
  id: PluginGroupId
  titleKey: string
  keys: readonly string[]
}

const ENTRY_SEGMENTS: Record<PluginEntry, string> = {
  tags: 'tags',
  lexicon: 'lexicon',
  qa: 'qa',
  excel: 'excel',
  graph: 'graph',
  workflows: 'workflows',
  database: 'database',
}

const PREFIX = 'v3.namespace'

export const PLUGIN_CATALOG: readonly PluginCatalogEntry[] = [
  {
    key: 'source.file',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceFile`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceFile`,
  },
  {
    key: 'source.web',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceWeb`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceWeb`,
  },
  {
    key: 'source.api',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceApi`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceApi`,
  },
  {
    key: 'source.manual',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceManual`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceManual`,
  },
  {
    key: 'source.business_record',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceBusinessRecord`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceBusinessRecord`,
  },
  {
    key: 'source.database',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceDatabase`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceDatabase`,
    entry: 'database',
  },
  {
    key: 'parser-router',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserRouter`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserRouter`,
  },
  {
    key: 'passage.index',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.passageIndex`,
    descriptionKey: `${PREFIX}.pluginDescriptions.passageIndex`,
  },
  {
    key: 'passage.publish',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.passagePublish`,
    descriptionKey: `${PREFIX}.pluginDescriptions.passagePublish`,
  },
  {
    key: 'processing.workflow',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.processingWorkflow`,
    descriptionKey: `${PREFIX}.pluginDescriptions.processingWorkflow`,
    entry: 'workflows',
  },
  {
    key: 'document.tags',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.documentTags`,
    descriptionKey: `${PREFIX}.pluginDescriptions.documentTags`,
    entry: 'tags',
  },
  {
    key: 'document.excel',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.documentExcel`,
    descriptionKey: `${PREFIX}.pluginDescriptions.documentExcel`,
    entry: 'excel',
  },
  {
    key: 'document.qa',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.documentQa`,
    descriptionKey: `${PREFIX}.pluginDescriptions.documentQa`,
    entry: 'qa',
  },
  {
    key: 'retrieval.lexicon',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.retrievalLexicon`,
    descriptionKey: `${PREFIX}.pluginDescriptions.retrievalLexicon`,
    entry: 'lexicon',
  },
  {
    key: 'semantic.graph',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.semanticGraph`,
    descriptionKey: `${PREFIX}.pluginDescriptions.semanticGraph`,
    entry: 'graph',
  },
]

export const PLUGIN_GROUPS: readonly PluginGroupDefinition[] = [
  {
    id: 'source',
    titleKey: `${PREFIX}.pluginGroups.source`,
    keys: [
      'source.file',
      'source.web',
      'source.api',
      'source.manual',
      'source.business_record',
      'source.database',
    ],
  },
  {
    id: 'processing',
    titleKey: `${PREFIX}.pluginGroups.processing`,
    keys: ['parser-router', 'passage.index', 'passage.publish', 'processing.workflow'],
  },
  {
    id: 'knowledge',
    titleKey: `${PREFIX}.pluginGroups.knowledge`,
    keys: [
      'document.tags',
      'document.excel',
      'document.qa',
      'retrieval.lexicon',
      'semantic.graph',
    ],
  },
]

const BY_KEY = new Map(PLUGIN_CATALOG.map((entry) => [entry.key, entry]))

export function getPluginCatalogEntry(key: string): PluginCatalogEntry | undefined {
  return BY_KEY.get(key)
}

export function pluginEntryPath(
  namespaceId: string,
  entry: PluginEntry,
  suffix = '',
): string {
  return `/namespaces/${encodeURIComponent(namespaceId)}/${ENTRY_SEGMENTS[entry]}${suffix}`
}
