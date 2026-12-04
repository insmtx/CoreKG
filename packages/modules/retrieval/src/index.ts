export { fuseRankings, RRF_K, RERANK_CANDIDATES, DEFAULT_TOP_K } from "./domain/rrf.js";
export type { FusedRank } from "./domain/rrf.js";
export type {
  RetrievalDegradation,
  RetrievalEvidenceRef,
  RetrievalInput,
  RetrievalItem,
  RetrievalMode,
  RetrievalOutput,
} from "./domain/retrieval.js";
export { RetrievalService } from "./application/retrieval-service.js";
export type {
  EvidenceLookupPort,
  QueryEmbedder,
  RerankPort,
  RetrievalAclPort,
  RetrievalServiceDeps,
} from "./application/ports.js";
