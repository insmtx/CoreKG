export { fuseRankings, RRF_K, RERANK_CANDIDATES, DEFAULT_TOP_K } from "./domain/rrf.js";
export type { FusedRank, FuseRankingsOptions } from "./domain/rrf.js";
export {
  DEFAULT_RETRIEVAL_CONFIG,
  resolveRetrievalConfig,
} from "./domain/retrieval-config.js";
export type { RetrievalConfig, EffectiveRetrievalMode } from "./domain/retrieval-config.js";
export type {
  RetrievalContentBlock,
  RetrievalDegradation,
  RetrievalEvidenceRef,
  RetrievalFigureBlock,
  RetrievalInput,
  RetrievalItem,
  RetrievalMode,
  RetrievalOutput,
  RetrievalTableBlock,
} from "./domain/retrieval.js";
export { RetrievalService } from "./application/retrieval-service.js";
export type {
  EvidenceLookupPort,
  QaHit,
  QaSearchPort,
  QueryEmbedder,
  QueryExpansionPort,
  RerankPort,
  RetrievalAclPort,
  RetrievalAssetPort,
  RetrievalContentRequestItem,
  RetrievalQueryEvent,
  RetrievalQueryHook,
  RetrievalServiceDeps,
} from "./application/ports.js";
export { createRetrievalModule } from "./module.js";
export type { RetrievalGateway, RetrievalModuleDeps } from "./module.js";
export { registerRetrievalRoutes } from "./interfaces/retrieval.routes.js";
export type {
  RetrievalAuthenticator,
  RetrievalPrincipal,
  NamespaceDirectoryLike,
  RetrievalRouteDeps,
  SpaceDirectoryLike,
} from "./interfaces/retrieval.routes.js";
export { LexiconService } from "./application/lexicon-service.js";
export type {
  LexiconEntry,
  LexiconKind,
  SynonymGroup,
} from "./domain/lexicon.js";
export {
  PostgresLexiconRepository,
} from "./infrastructure/postgres-lexicon.repository.js";
export type {
  LexiconRepository,
  ListLexiconInput,
  NewLexiconGroup,
  UpdateLexiconGroup,
} from "./application/ports.js";
export { registerLexiconRoutes } from "./interfaces/lexicon.routes.js";
export {
  elasticsearchRetrieverManifest,
  retrievalLexiconManifest,
} from "./plugins/retrieval-plugins.js";
export type {
  LexiconAuthorizerLike,
  LexiconRouteDeps,
} from "./interfaces/lexicon.routes.js";
