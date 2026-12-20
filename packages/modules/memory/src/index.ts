export {
  CONFLICT_SIMILARITY_TRGM,
  CONFLICT_SIMILARITY_VECTOR,
  DEFAULT_CONFIDENCE,
  DEFAULT_IMPORTANCE,
  maxSensitivity,
  MEMORY_SCOPES,
  MEMORY_STATUSES,
  MEMORY_TYPES,
  MIN_AUTO_CONFIDENCE,
  resolveSensitivity,
  retentionClassFor,
  sensitivityFromProvenance,
  sensitivityRank,
} from "./domain/memory.js";
export type { MemoryItem, MemoryScopeType, MemoryStatus, MemoryType } from "./domain/memory.js";
export { MemoryWriteService } from "./application/memory-write-service.js";
export type { MemoryWriteServiceDeps } from "./application/memory-write-service.js";
export {
  createMemoryReembedHandler,
  DEFAULT_REEMBED_BATCH,
  MEMORY_REEMBED_JOB_TYPE,
  MEMORY_REEMBED_QUEUE,
  MemoryEmbeddingService,
} from "./application/memory-embedding-service.js";
export type {
  MemoryEmbeddingServiceDeps,
  MemoryRebuildRunner,
  RecallVectorInput,
  RebuildInput,
  WriteVectorsInput,
} from "./application/memory-embedding-service.js";
export {
  ARCHIVE_IMPORTANCE_THRESHOLD,
  COMPACTION_IDLE_DAYS,
  createMemoryCompactionHandler,
  DECAY_FACTOR,
  DECAY_IDLE_DAYS,
  DEFAULT_COMPACTION_LIMIT,
  LOW_IMPORTANCE_THRESHOLD,
  MEMORY_COMPACTION_JOB_TYPE,
  MEMORY_COMPACTION_QUEUE,
  MemoryCompactionService,
  SUMMARY_MAX_CHARS,
} from "./application/memory-compaction-service.js";
export type {
  MemoryCompactionInput,
  MemoryCompactionResult,
  MemoryCompactionRunner,
  MemoryCompactionServiceDeps,
} from "./application/memory-compaction-service.js";
export {
  ConversationEpisodeExtractor,
  createMemoryExtractHandler,
  EPISODE_MAX_CHARS,
  MemoryExtractionService,
} from "./application/memory-extraction-service.js";
export type {
  ExtractedMemory,
  ExtractInput,
  MemoryExtractionServiceDeps,
  MemoryExtractor,
} from "./application/memory-extraction-service.js";
export {
  createMemoryEnqueuer,
  MEMORY_EXTRACT_JOB_TYPE,
  MEMORY_QUEUE,
} from "./application/memory-enqueuer.js";
export type { MemoryEnqueuer, MemoryExtractEvent } from "./application/memory-enqueuer.js";
export {
  DEFAULT_RECALL_TOP_K,
  MAX_RECALL_TOP_K,
  MemoryRecallService,
  memoryPrincipal,
} from "./application/memory-recall-service.js";
export type { MemoryRecallServiceDeps } from "./application/memory-recall-service.js";
export type {
  ConflictQuery,
  CorrectMemoryInput,
  CurrentMemoryPatch,
  Executor,
  ListMemoryInput,
  MemoryActor,
  MemoryConflictPort,
  MemoryEmbeddingGateway,
  MemoryEmbeddingIndexer,
  MemoryExportFilter,
  MemoryExportResult,
  MemoryListFilter,
  MemoryNamespaceAccess,
  MemoryRecallOutcome,
  MemoryRecallPort,
  MemoryRecallQuery,
  MemoryRepository,
  MemoryScopeIdentity,
  MemoryScopeRef,
  MemorySearchPort,
  MemorySearchScope,
  MemoryVectorCandidate,
  MemoryVectorRecallPort,
  MemoryVectorRepository,
  MissingVectorRow,
  MemoryWriteResult,
  NewMemoryItem,
  NewMemoryVersion,
  RecallMemoryInput,
  SearchListInput,
  SearchRecallInput,
  Trx,
  VectorRebuildOutcome,
  VectorWriteOutcome,
  WriteMemoryInput,
} from "./application/ports.js";
export { PostgresMemoryRepository } from "./infrastructure/postgres-memory.repository.js";
export { PostgresMemorySearch } from "./infrastructure/postgres-memory-search.js";
export { PostgresMemoryVectorRepository } from "./infrastructure/postgres-memory-vector.repository.js";
export { createMemoryEmbeddingGateway } from "./infrastructure/model-gateway-embedding.js";
export type { ModelGatewayEmbeddingSource } from "./infrastructure/model-gateway-embedding.js";
export { createMemoryModule } from "./module.js";
export type { MemoryModuleDeps, MemoryModuleServices } from "./module.js";
export {
  registerMemoryRoutes,
  type MemoryAuthenticator,
  type MemoryAuthorizerLike,
  type MemoryRoutesDeps,
  type MemorySpacesLike,
} from "./interfaces/memory.routes.js";
