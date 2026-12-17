export type PluginGroupId = 'source' | 'processing' | 'knowledge'

export type PluginEntry =
  | 'tags'
  | 'lexicon'
  | 'qa'
  | 'excel'
  | 'graph'
  | 'workflows'
  | 'database'

export type PluginNameKey =
  | 'v3.namespace.pluginNames.sourceFile'
  | 'v3.namespace.pluginNames.sourceWeb'
  | 'v3.namespace.pluginNames.sourceApi'
  | 'v3.namespace.pluginNames.sourceManual'
  | 'v3.namespace.pluginNames.sourceBusinessRecord'
  | 'v3.namespace.pluginNames.sourceDatabase'
  | 'v3.namespace.pluginNames.parserRouter'
  | 'v3.namespace.pluginNames.passageIndex'
  | 'v3.namespace.pluginNames.passagePublish'
  | 'v3.namespace.pluginNames.processingWorkflow'
  | 'v3.namespace.pluginNames.documentTags'
  | 'v3.namespace.pluginNames.documentExcel'
  | 'v3.namespace.pluginNames.documentQa'
  | 'v3.namespace.pluginNames.retrievalLexicon'
  | 'v3.namespace.pluginNames.semanticGraph'
  | 'v3.namespace.pluginNames.toolWebSearch'
  | 'v3.namespace.pluginNames.toolWebFetch'

export type PluginDescriptionKey =
  | 'v3.namespace.pluginDescriptions.sourceFile'
  | 'v3.namespace.pluginDescriptions.sourceWeb'
  | 'v3.namespace.pluginDescriptions.sourceApi'
  | 'v3.namespace.pluginDescriptions.sourceManual'
  | 'v3.namespace.pluginDescriptions.sourceBusinessRecord'
  | 'v3.namespace.pluginDescriptions.sourceDatabase'
  | 'v3.namespace.pluginDescriptions.parserRouter'
  | 'v3.namespace.pluginDescriptions.passageIndex'
  | 'v3.namespace.pluginDescriptions.passagePublish'
  | 'v3.namespace.pluginDescriptions.processingWorkflow'
  | 'v3.namespace.pluginDescriptions.documentTags'
  | 'v3.namespace.pluginDescriptions.documentExcel'
  | 'v3.namespace.pluginDescriptions.documentQa'
  | 'v3.namespace.pluginDescriptions.retrievalLexicon'
  | 'v3.namespace.pluginDescriptions.semanticGraph'
  | 'v3.namespace.pluginDescriptions.toolWebSearch'
  | 'v3.namespace.pluginDescriptions.toolWebFetch'

export interface PluginCatalogEntry {
  key: string
  group: PluginGroupId
  nameKey: PluginNameKey
  descriptionKey: PluginDescriptionKey
  entry?: PluginEntry
}

export type PluginGroupTitleKey =
  | 'v3.namespace.pluginGroups.source'
  | 'v3.namespace.pluginGroups.processing'
  | 'v3.namespace.pluginGroups.knowledge'

export interface PluginGroupDefinition {
  id: PluginGroupId
  titleKey: PluginGroupTitleKey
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
  {
    key: 'tool.web_search',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.toolWebSearch`,
    descriptionKey: `${PREFIX}.pluginDescriptions.toolWebSearch`,
  },
  {
    key: 'tool.web_fetch',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.toolWebFetch`,
    descriptionKey: `${PREFIX}.pluginDescriptions.toolWebFetch`,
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
      'tool.web_search',
      'tool.web_fetch',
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
