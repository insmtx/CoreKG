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
export { PostgresPassageRepository } from "./infrastructure/postgres-passage.repository.js";
export type {
  BuildResult,
  DocumentIndexPort,
  EvidenceWriter,
  PassageEvidence,
  PassageRepository,
  PassageServiceDeps,
  PassageVersionContext,
  ReembedCandidate,
  StoredChunk,
} from "./application/ports.js";
