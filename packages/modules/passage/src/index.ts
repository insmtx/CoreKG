export {
  CHUNKER_VERSION,
  EMBED_DIMENSIONS,
  MAX_CHUNK_TOKENS,
} from "./domain/passage.js";
export type {
  ChunkDraft,
  PassageContentType,
  PassageDraft,
  RenderableBlock,
} from "./domain/passage.js";
export { estimateTokens } from "./domain/estimate.js";
export { buildPassages } from "./application/chunker.js";
export { PassageService } from "./application/passage-service.js";
export {
  INDEX_JOB_TYPE,
  INDEX_QUEUE,
  REEMBED_JOB_TYPE,
  createPassageIndexEnqueuer,
} from "./application/index-enqueuer.js";
export type { PassageIndexEnqueuer } from "./application/index-enqueuer.js";
export { registerPassageConsumers } from "./application/consumers.js";
export {
  createIndexJobHandler,
  type IndexJobHandlerDeps,
} from "./application/index-job-handler.js";
export { createPassageModule, createPassageServices } from "./module.js";
export type { PassageModuleDeps, PassageServices } from "./module.js";
export {
  createPassageIndexHandler,
  passageIndexManifest,
} from "./plugins/index-plugin.js";
export type { PassageIndexDeps } from "./plugins/index-plugin.js";
export { PostgresPassageRepository } from "./infrastructure/postgres-passage.repository.js";
export { createPassageList } from "./infrastructure/postgres-passage-list.js";
export type {
  PassageListItem,
  PassageListPage,
  PassageListPort,
} from "./application/list-port.js";
export { PostgresPassageSearch } from "./infrastructure/postgres-passage-search.js";
export type {
  PassageHit,
  PassageSearchFilter,
  PassageSearchPort,
} from "./application/search-port.js";
export type {
  BuildResult,
  DocumentIndexPort,
  EvidenceWriter,
  PassageEvidence,
  PassageRepository,
  PassageServiceDeps,
  PassageVersionContext,
  ReembedCandidate,
  StepVersionLookup,
  StoredChunk,
} from "./application/ports.js";
