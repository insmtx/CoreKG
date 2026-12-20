export {
  buildRequestSummary,
  canonicalJson,
  canonicalRequestHash,
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_BYTES,
  QUERY_MAX_CONCURRENCY,
  QUERY_MAX_ROWS,
  QUERY_MAX_TARGETS,
  QUERY_MAX_TIMEOUT_MS,
  QUERY_REQUEST_SUMMARY_MAX,
  QUERY_SOURCE_KINDS,
  truncateResult,
} from "./domain/query.js";
export type {
  CanonicalQueryRequest,
  QueryExecutionInput,
  QueryExecutionResult,
  QueryPrincipal,
  QueryResultLimits,
  QuerySourceBinding,
  QuerySourceDescriptor,
  QuerySourceKind,
  QuerySourcePort,
} from "./domain/query.js";
export { QuerySourceService } from "./application/query-source-service.js";
export type {
  QuerySourceServiceDeps,
  RegisterQuerySourceInput,
} from "./application/query-source-service.js";
export { QuerySourceRegistry } from "./application/query-source-registry.js";
export { QueryExecutionService } from "./application/query-execution-service.js";
export type {
  ExecuteQueryInput,
  QueryActor,
  QueryExecutionServiceDeps,
  QueryRunItem,
  QueryRunResult,
  QueryTarget,
} from "./application/query-execution-service.js";
export { QueryResultService } from "./application/query-result-service.js";
export type {
  QueryResultServiceDeps,
  SaveQueryResultInput,
  SaveQueryResultOutput,
} from "./application/query-result-service.js";
export { PostgresQueryRepository } from "./infrastructure/postgres-query.repository.js";
export { InternalKnowledgeSource, type RetrievalPort } from "./infrastructure/adapters/internal-knowledge-source.js";
export { InternalMemorySource } from "./infrastructure/adapters/internal-memory-source.js";
export { DatabaseSource, type DatabaseSourceDeps, type DatabaseSourceKind } from "./infrastructure/adapters/database-source.js";
export { ObjectFilesSource, type ObjectFilesSourceDeps, type FileListPort } from "./infrastructure/adapters/object-files-source.js";
export { SaasApiSource, type SaasApiSourceDeps } from "./infrastructure/adapters/saas-api-source.js";
export { PluginSource, type PluginSourceDeps } from "./infrastructure/adapters/plugin-source.js";
export { createQueryModule } from "./module.js";
export type { QueryModuleDeps } from "./module.js";
export { registerQueryRoutes } from "./interfaces/query.routes.js";
export type {
  QueryAgentDirectory,
  QueryAuthenticator,
  QueryRoutesDeps,
  QuerySpacesLike,
} from "./interfaces/query.routes.js";
export type {
  Executor,
  FileServicePort,
  NewQueryRun,
  NewQuerySavedResult,
  NewQuerySource,
  QueryPrincipalKind,
  QueryRepository,
  QueryRun,
  QueryRunKind,
  QueryRunStatus,
  QuerySavedResult,
  QuerySavedResultStatus,
  QuerySource,
  QuerySourceKey,
  QuerySourceStatus,
  Trx,
} from "./application/ports.js";
