export type PluginGroupId = 'source' | 'processing' | 'knowledge'

export type PluginEntry =
  | 'tags'
  | 'lexicon'
  | 'qa'
  | 'excel'
  | 'graph'
  | 'workflows'
  | 'database'
  | 'docs'

export type PluginNameKey =
  | 'v3.namespace.pluginNames.sourceFile'
  | 'v3.namespace.pluginNames.sourceWeb'
  | 'v3.namespace.pluginNames.sourceApi'
  | 'v3.namespace.pluginNames.sourceManual'
  | 'v3.namespace.pluginNames.sourceBusinessRecord'
  | 'v3.namespace.pluginNames.sourceDatabase'
  | 'v3.namespace.pluginNames.sourceConfluence'
  | 'v3.namespace.pluginNames.sourceGoogleDrive'
  | 'v3.namespace.pluginNames.sourceGmail'
  | 'v3.namespace.pluginNames.sourceSlack'
  | 'v3.namespace.pluginNames.parserRouter'
  | 'v3.namespace.pluginNames.parserMineru'
  | 'v3.namespace.pluginNames.parserPlaintext'
  | 'v3.namespace.pluginNames.parserExcel'
  | 'v3.namespace.pluginNames.parserDocx'
  | 'v3.namespace.pluginNames.parserPptx'
  | 'v3.namespace.pluginNames.parserHtml'
  | 'v3.namespace.pluginNames.parserXls'
  | 'v3.namespace.pluginNames.parserPpt'
  | 'v3.namespace.pluginNames.parserDoc'
  | 'v3.namespace.pluginNames.transformMultimodal'
  | 'v3.namespace.pluginNames.transformAsr'
  | 'v3.namespace.pluginNames.parserVideo'
  | 'v3.namespace.pluginNames.parserImage'
  | 'v3.namespace.pluginNames.parserAudio'
  | 'v3.namespace.pluginNames.passageIndex'
  | 'v3.namespace.pluginNames.chunkerV1'
  | 'v3.namespace.pluginNames.chunkerV2'
  | 'v3.namespace.pluginNames.chunkerV3'
  | 'v3.namespace.pluginNames.chunkerHeadingV1'
  | 'v3.namespace.pluginNames.chunkerWindowV1'
  | 'v3.namespace.pluginNames.passagePublish'
  | 'v3.namespace.pluginNames.processingWorkflow'
  | 'v3.namespace.pluginNames.documentTags'
  | 'v3.namespace.pluginNames.documentExcel'
  | 'v3.namespace.pluginNames.documentQa'
  | 'v3.namespace.pluginNames.retrievalLexicon'
  | 'v3.namespace.pluginNames.retrieverEs'
  | 'v3.namespace.pluginNames.semanticGraph'
  | 'v3.namespace.pluginNames.chatQa'
  | 'v3.namespace.pluginNames.chatForestAgent'
  | 'v3.namespace.pluginNames.chatAgent'
  | 'v3.namespace.pluginNames.toolWebSearch'
  | 'v3.namespace.pluginNames.toolWebFetch'

export type PluginDescriptionKey =
  | 'v3.namespace.pluginDescriptions.sourceFile'
  | 'v3.namespace.pluginDescriptions.sourceWeb'
  | 'v3.namespace.pluginDescriptions.sourceApi'
  | 'v3.namespace.pluginDescriptions.sourceManual'
  | 'v3.namespace.pluginDescriptions.sourceBusinessRecord'
  | 'v3.namespace.pluginDescriptions.sourceDatabase'
  | 'v3.namespace.pluginDescriptions.sourceConfluence'
  | 'v3.namespace.pluginDescriptions.sourceGoogleDrive'
  | 'v3.namespace.pluginDescriptions.sourceGmail'
  | 'v3.namespace.pluginDescriptions.sourceSlack'
  | 'v3.namespace.pluginDescriptions.parserRouter'
  | 'v3.namespace.pluginDescriptions.parserMineru'
  | 'v3.namespace.pluginDescriptions.parserPlaintext'
  | 'v3.namespace.pluginDescriptions.parserExcel'
  | 'v3.namespace.pluginDescriptions.parserDocx'
  | 'v3.namespace.pluginDescriptions.parserPptx'
  | 'v3.namespace.pluginDescriptions.parserHtml'
  | 'v3.namespace.pluginDescriptions.parserXls'
  | 'v3.namespace.pluginDescriptions.parserPpt'
  | 'v3.namespace.pluginDescriptions.parserDoc'
  | 'v3.namespace.pluginDescriptions.transformMultimodal'
  | 'v3.namespace.pluginDescriptions.transformAsr'
  | 'v3.namespace.pluginDescriptions.parserVideo'
  | 'v3.namespace.pluginDescriptions.parserImage'
  | 'v3.namespace.pluginDescriptions.parserAudio'
  | 'v3.namespace.pluginDescriptions.passageIndex'
  | 'v3.namespace.pluginDescriptions.chunkerV1'
  | 'v3.namespace.pluginDescriptions.chunkerV2'
  | 'v3.namespace.pluginDescriptions.chunkerV3'
  | 'v3.namespace.pluginDescriptions.chunkerHeadingV1'
  | 'v3.namespace.pluginDescriptions.chunkerWindowV1'
  | 'v3.namespace.pluginDescriptions.passagePublish'
  | 'v3.namespace.pluginDescriptions.processingWorkflow'
  | 'v3.namespace.pluginDescriptions.documentTags'
  | 'v3.namespace.pluginDescriptions.documentExcel'
  | 'v3.namespace.pluginDescriptions.documentQa'
  | 'v3.namespace.pluginDescriptions.retrievalLexicon'
  | 'v3.namespace.pluginDescriptions.retrieverEs'
  | 'v3.namespace.pluginDescriptions.semanticGraph'
  | 'v3.namespace.pluginDescriptions.chatQa'
  | 'v3.namespace.pluginDescriptions.chatForestAgent'
  | 'v3.namespace.pluginDescriptions.chatAgent'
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
  docs: 'docs',
}

const PREFIX = 'v3.namespace'

export const PLUGIN_CATALOG: readonly PluginCatalogEntry[] = [
  {
    key: 'source.file',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceFile`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceFile`,
    entry: 'docs',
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
    key: 'source.confluence',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceConfluence`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceConfluence`,
  },
  {
    key: 'source.google_drive',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceGoogleDrive`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceGoogleDrive`,
  },
  {
    key: 'source.gmail',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceGmail`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceGmail`,
  },
  {
    key: 'source.slack',
    group: 'source',
    nameKey: `${PREFIX}.pluginNames.sourceSlack`,
    descriptionKey: `${PREFIX}.pluginDescriptions.sourceSlack`,
  },
  {
    key: 'parser-router',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserRouter`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserRouter`,
  },
  {
    key: 'parser.mineru',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserMineru`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserMineru`,
  },
  {
    key: 'parser.plaintext',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserPlaintext`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserPlaintext`,
  },
  {
    key: 'parser.excel',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserExcel`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserExcel`,
  },
  {
    key: 'parser.docx',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserDocx`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserDocx`,
  },
  {
    key: 'parser.pptx',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserPptx`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserPptx`,
  },
  {
    key: 'parser.html',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserHtml`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserHtml`,
  },
  {
    key: 'parser.image',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserImage`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserImage`,
  },
  {
    key: 'parser.video',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserVideo`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserVideo`,
  },
  {
    key: 'parser.audio',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserAudio`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserAudio`,
  },
  {
    key: 'parser.doc',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserDoc`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserDoc`,
  },
  {
    key: 'parser.ppt',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserPpt`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserPpt`,
  },
  {
    key: 'parser.xls',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.parserXls`,
    descriptionKey: `${PREFIX}.pluginDescriptions.parserXls`,
  },
  {
    key: 'passage.index',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.passageIndex`,
    descriptionKey: `${PREFIX}.pluginDescriptions.passageIndex`,
  },
  {
    key: 'chunker.v1',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.chunkerV1`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chunkerV1`,
  },
  {
    key: 'chunker.v2',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.chunkerV2`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chunkerV2`,
  },
  {
    key: 'chunker.v3',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.chunkerV3`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chunkerV3`,
  },
  {
    key: 'chunker.heading-v1',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.chunkerHeadingV1`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chunkerHeadingV1`,
  },
  {
    key: 'chunker.window-v1',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.chunkerWindowV1`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chunkerWindowV1`,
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
    key: 'transform.multimodal',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.transformMultimodal`,
    descriptionKey: `${PREFIX}.pluginDescriptions.transformMultimodal`,
  },
  {
    key: 'transform.asr',
    group: 'processing',
    nameKey: `${PREFIX}.pluginNames.transformAsr`,
    descriptionKey: `${PREFIX}.pluginDescriptions.transformAsr`,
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
    key: 'retriever.es',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.retrieverEs`,
    descriptionKey: `${PREFIX}.pluginDescriptions.retrieverEs`,
  },
  {
    key: 'semantic.graph',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.semanticGraph`,
    descriptionKey: `${PREFIX}.pluginDescriptions.semanticGraph`,
    entry: 'graph',
  },
  {
    key: 'chat.qa',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.chatQa`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chatQa`,
  },
  {
    key: 'chat.forest_agent',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.chatForestAgent`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chatForestAgent`,
  },
  {
    key: 'chat.agent',
    group: 'knowledge',
    nameKey: `${PREFIX}.pluginNames.chatAgent`,
    descriptionKey: `${PREFIX}.pluginDescriptions.chatAgent`,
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
      'source.confluence',
      'source.google_drive',
      'source.gmail',
      'source.slack',
    ],
  },
  {
    id: 'processing',
    titleKey: `${PREFIX}.pluginGroups.processing`,
    keys: [
      'parser-router',
      'parser.mineru',
      'parser.plaintext',
      'parser.excel',
      'parser.docx',
      'parser.pptx',
      'parser.html',
      'parser.image',
      'parser.video',
      'parser.audio',
      'parser.doc',
      'parser.ppt',
      'parser.xls',
      'passage.index',
      'chunker.v1',
      'chunker.v2',
      'chunker.v3',
      'chunker.heading-v1',
      'chunker.window-v1',
      'passage.publish',
      'processing.workflow',
      'transform.multimodal',
      'transform.asr',
    ],
  },
  {
    id: 'knowledge',
    titleKey: `${PREFIX}.pluginGroups.knowledge`,
    keys: [
      'document.tags',
      'document.excel',
      'document.qa',
      'retrieval.lexicon',
      'retriever.es',
      'semantic.graph',
      'chat.qa',
      'chat.forest_agent',
      'chat.agent',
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

const ENTRY_VALUES = Object.keys(ENTRY_SEGMENTS) as PluginEntry[]

function isPluginEntry(value: string | undefined): value is PluginEntry {
  return value !== undefined && ENTRY_VALUES.includes(value as PluginEntry)
}

export function entryOfPlugin(plugin: {
  key: string
  ui?: { entry?: string | undefined }
}): PluginEntry | undefined {
  const catalog = getPluginCatalogEntry(plugin.key)
  if (catalog?.entry !== undefined) return catalog.entry
  const uiEntry = plugin.ui?.entry
  return isPluginEntry(uiEntry) ? uiEntry : undefined
}

export function canAccessPluginEntry(entry: PluginEntry, isAdmin: boolean): boolean {
  return entry === 'tags' || entry === 'lexicon' ? isAdmin : true
}
