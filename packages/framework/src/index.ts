export { createServer, startServer } from "./http/server.js";
export type { AppServer, ServerDeps } from "./http/server.js";

export { loadConfig } from "./config/load-config.js";
export type { LoadConfigOptions } from "./config/load-config.js";
export { loadServerConfig } from "./config/server-config.js";
export type { ServerConfig } from "./config/server-config.js";

export { createLogger } from "./logging/logger.js";
export type { LoggerOptions } from "./logging/logger.js";
export type { Logger } from "pino";

export {
  createTraceId,
  enterRequestContext,
  getRequestContext,
  requireRequestContext,
  runWithRequestContext,
  updateRequestContext,
} from "./context/request-context.js";
export type { RequestContext } from "./context/request-context.js";

export { AppError, toApiError } from "./errors/app-error.js";
export type { ApiErrorBody } from "./errors/app-error.js";

export {
  recordElasticsearchSync,
  recordGraphIndexVerify,
  recordHttpRequest,
  recordPermissionDenied,
  recordSearchReconcile,
  setSpanIdentity,
  shutdownTelemetry,
  startTelemetry,
} from "./observability/telemetry.js";
export type {
  ElasticsearchSyncMetric,
  GraphIndexVerifyMetric,
  HttpRequestMetric,
  SearchReconcileMetric,
  Telemetry,
  TelemetryOptions,
} from "./observability/telemetry.js";

export { createId, isPublicId, withPublicIdRetry } from "./id/public-id.js";

export { createApplication } from "./lifecycle/application.js";
export type {
  Application,
  CreateApplicationOptions,
  ModuleContext,
  ModuleDefinition,
} from "./lifecycle/application.js";
export { startService } from "./lifecycle/start-service.js";
export type { StartServiceOptions } from "./lifecycle/start-service.js";

export { createDb, destroyDb } from "./db/client.js";
export type { Database, Db, DbOptions } from "./db/client.js";
export { withTransaction } from "./db/transaction.js";
export { discoverMigrations, runMigrations, splitStatements } from "./db/migrate.js";
export type { Migration } from "./db/migrate.js";

export { JobRuntime } from "./jobs/job-runtime.js";
export type { JobRuntimeOptions } from "./jobs/job-runtime.js";
export { PostgresJobQueue } from "./jobs/postgres-job-queue.js";
export type { PostgresJobQueueOptions } from "./jobs/postgres-job-queue.js";
export { createJobsModule } from "./jobs/jobs-module.js";
export type { JobsModuleDeps, NamespaceTaskAuthorizer } from "./jobs/jobs-module.js";
export { registerTaskRoutes } from "./jobs/task-routes.js";
export type {
  TaskAuthenticator,
  TaskPrincipal,
  TaskRouteDeps,
} from "./jobs/task-routes.js";
export type {
  ClaimJobsInput,
  DeadLettersInput,
  Job,
  JobHandler,
  JobListPage,
  JobQueue,
  JobStatus,
  ListJobsInput,
  SubmitJobInput,
  SubmitJobResult,
} from "./jobs/types.js";

export {
  EXTERNAL_OPERATION_STATUSES,
  ExternalOperationService,
  ExternalOperationUnknownError,
  PostgresExternalOperationRepository,
  externalRequestHash,
} from "./operations/index.js";
export type {
  ExternalOperation,
  ExternalOperationClaimResult,
  ExternalOperationContext,
  ExternalOperationExecuteOptions,
  ExternalOperationListInput,
  ExternalOperationServiceDeps,
  ExternalOperationStatus,
} from "./operations/index.js";

export { ConsumerRegistry } from "./event-bus/consumer-registry.js";
export type { EventHandler, RegisteredConsumer } from "./event-bus/consumer-registry.js";
export { OutboxPublisher, PostgresOutboxWriter } from "./event-bus/outbox-publisher.js";
export type { IdempotentOutboxWriter, OutboxPublisherOptions, OutboxWriter } from "./event-bus/outbox-publisher.js";

export { InMemoryPluginRegistry, createPluginRegistry } from "./plugins/registry.js";
export type { PluginRegistry, RegisteredPlugin } from "./plugins/registry.js";
export { createPluginCatalog } from "./plugins/catalog.js";
export type { PluginCatalog } from "./plugins/catalog.js";
export { validatePluginManifest } from "./plugins/validate.js";
export { allowAllPluginGate } from "./plugins/gate.js";
export type { NamespacePluginGate } from "./plugins/gate.js";
export { InProcessPluginHost } from "./plugins/host.js";
export type { PluginHost } from "./plugins/host.js";
export type {
  ArtifactContract,
  ParserExecution,
  ParserPluginRouting,
  PluginHandler,
  PluginKind,
  PluginManifest,
  PluginStepResult,
  PluginUiEntry,
  StepArtifact,
  StepRequest,
} from "./plugins/types.js";

export {
  SOURCE_REF_PATTERN,
  configSecretError,
  isAllowedSourceRef,
} from "./config/secret-ref.js";

export type {
  ObjectStoragePort,
  PutObjectInput,
  PutObjectResult,
} from "./storage/object-storage.js";
export type {
  ByteRange,
  ObjectStream,
  PutStreamInput,
  StreamingObjectStoragePort,
} from "./storage/streaming-object-storage.js";

export { writeAuditLog, redactAuditValue, isSensitiveAuditKey } from "./audit/audit-log.js";
export type { AuditEntry } from "./audit/audit-log.js";
export { assertPublicHttpUrl, isHttpUrl, isPrivateHost } from "./net/url-safety.js";

export {
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
} from "./import/limits.js";
export type { ImportModelGateway } from "./import/gateway.js";
export { readImportText } from "./import/file-reader.js";
export type { ReadImportTextOptions } from "./import/file-reader.js";
export { readImportMultipart } from "./import/multipart.js";
export type {
  ImportMultipartResult,
  ReadImportMultipartOptions,
} from "./import/multipart.js";
export { parseImportArray, stripCodeFence } from "./import/extract.js";
