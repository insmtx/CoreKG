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
  QaHit,
  QaSearchPort,
  QueryEmbedder,
  RerankPort,
  RetrievalAclPort,
  RetrievalServiceDeps,
} from "./application/ports.js";
export { createRetrievalModule } from "./module.js";
export type { RetrievalGateway, RetrievalModuleDeps } from "./module.js";
export { registerRetrievalRoutes } from "./interfaces/retrieval.routes.js";
export type {
  RetrievalAuthenticator,
  RetrievalPrincipal,
  RetrievalRouteDeps,
  SpaceDirectoryLike,
} from "./interfaces/retrieval.routes.js";
