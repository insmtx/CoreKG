export {
  CHUNKER_VERSION,
  CHUNKER_VERSION_IDS,
  DEFAULT_EMBED_BATCH_SIZE,
  EMBED_DIMENSIONS,
  HEADING_CHUNKER_VERSION,
  LEGACY_CHUNKER_VERSION,
  MAX_CHUNK_TOKENS,
  MAX_EMBED_BATCH_SIZE,
  PASSAGE_TARGET_TOKENS,
  V2_CHUNKER_VERSION,
  WINDOW_CHUNKER_VERSION,
  WINDOW_CHUNK_TOKENS,
  WINDOW_OVERLAP_TOKENS,
} from "./domain/passage.js";
export type {
  ChunkDraft,
  ChunkerVersionId,
  PassageContentType,
  PassageDraft,
  RenderableBlock,
} from "./domain/passage.js";
export { estimateTokens } from "./domain/estimate.js";
export {
  buildHeadingPassages,
  buildLegacyPassages,
  buildPassages,
  buildV2Passages,
  buildWindowPassages,
} from "./application/chunker.js";
export {
  chunkPassages,
  chunkerStrategies,
  resolveChunkerStrategy,
} from "./application/chunker-strategy.js";
export type { ChunkerStrategy } from "./application/chunker-strategy.js";
export { PassageService } from "./application/passage-service.js";
export { PassageIndexEvolutionService } from "./application/index-evolution-service.js";
export type {
  ChunkerStatus,
  RebuildBatchResult,
} from "./application/index-evolution-service.js";
export {
  INDEX_JOB_TYPE,
  INDEX_QUEUE,
  REEMBED_JOB_TYPE,
  createPassageIndexEnqueuer,
} from "./application/index-enqueuer.js";
export type { PassageIndexEnqueuer } from "./application/index-enqueuer.js";
export { registerPassageConsumers } from "./application/consumers.js";
export { createPassageModule, createPassageServices } from "./module.js";
export type { PassageModuleDeps, PassageServices } from "./module.js";
export { PostgresPassageRepository } from "./infrastructure/postgres-passage.repository.js";
export { createPassageList } from "./infrastructure/postgres-passage-list.js";
export type {
  ChunkListItem,
  ChunkListInput,
  ChunkListPage,
  PassageListItem,
  PassageListPage,
  PassageListPort,
} from "./application/list-port.js";
export { PostgresPassageSearch } from "./infrastructure/postgres-passage-search.js";
export type { PostgresPassageSearchOptions } from "./infrastructure/postgres-passage-search.js";
export type {
  PassageHit,
  PassageSearchFilter,
  PassageSearchPort,
} from "./application/search-port.js";
export type {
  BuildResult,
  DocumentIndexPort,
  EvidenceWriter,
  ExternalOperationRunner,
  PassageEvidence,
  PassageRepository,
  PassageServiceDeps,
  PassageVersionContext,
  ReembedCandidate,
  StoredChunk,
} from "./application/ports.js";
export {
  PASSAGE_INDEX_VERSION,
  createIndexJobHandler,
  createPassageIndexHandler,
  passageIndexManifest,
} from "./plugins/index-plugin.js";
export type {
  IndexJobHandlerDeps,
  PassageIndexHandlerDeps,
} from "./plugins/index-plugin.js";
export {
  PASSAGE_PUBLISH_VERSION,
  createPassagePublishHandler,
  passagePublishManifest,
} from "./plugins/publish-plugin.js";
export type { PassagePublishHandlerDeps } from "./plugins/publish-plugin.js";
export {
  EXCEL_PUBLISH_VERSION,
  createExcelPublishHandler,
  excelPublishManifest,
} from "./plugins/excel-publish-plugin.js";
export type { ExcelPublishHandlerDeps } from "./plugins/excel-publish-plugin.js";
export { ElasticsearchPassageSearch } from "./application/elasticsearch-passage-search.js";
export { ElasticsearchIndexService } from "./application/elasticsearch-index-service.js";
export type {
  EsReconcileResult,
  EsReconcileStatus,
  EsSyncResult,
} from "./application/elasticsearch-index-service.js";
export type {
  ElasticsearchChunkClient,
  ElasticsearchIndexOptions,
  ElasticsearchKeywordPort,
  EsSearchHit,
  EsSearchResponse,
} from "./application/elasticsearch-ports.js";
export {
  SEARCH_PROJECTION_JOB_TYPE,
  SEARCH_PROJECTION_QUEUE,
  SEARCH_RECONCILE_JOB_TYPE,
  createElasticsearchReconcileJobHandler,
  createElasticsearchSyncJobHandler,
  registerElasticsearchConsumers,
} from "./application/elasticsearch-consumers.js";
