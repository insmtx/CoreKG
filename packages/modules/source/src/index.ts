export { createSourceModule, createSourceSyncService } from "./module.js";
export {
  SourceService,
  SYNC_JOB_TYPE,
  SYNC_QUEUE,
  effectiveSourceConfig,
} from "./application/source-service.js";
export { SyncService } from "./application/sync-service.js";
export { DatabaseConnectionService } from "./application/connection-service.js";
export { DatabaseHistoryService } from "./application/database-history-service.js";
export { DatabaseExecutionService } from "./application/database-execution-service.js";
export { DatabaseAgentService } from "./application/database-agent-service.js";
export { databaseConnectorConfig } from "./application/connection-service.js";
export { asDatabaseConnector } from "./application/connection-ports.js";
export { PostgresDatabaseConnectionRepository } from "./infrastructure/postgres-connection.repository.js";
export { PostgresDatabaseHistoryRepository } from "./infrastructure/postgres-database-history.repository.js";
export { PostgresDatabaseConnectionCleanupRepository } from "./infrastructure/postgres-database-cleanup.repository.js";
export { PostgresSourceRepository } from "./infrastructure/postgres-source.repository.js";
export {
  DATABASE_CONNECTION_AUTHORIZATION_STATUSES,
  DATABASE_CONNECTION_STATUSES,
  DATABASE_DRIVERS,
  toTableRows,
} from "./domain/connection.js";
export {
  SOURCE_STATUSES,
  SOURCE_TYPES,
  SYNC_MODES,
  SYNC_RESULTS,
  configSecretError,
  isAllowedSourceRef,
  isFullSyncCursor,
  sourcePluginKey,
} from "./domain/source.js";
export {
  sourceApiManifest,
  sourceBusinessRecordManifest,
  sourceConfluenceManifest,
  sourceDatabaseManifest,
  sourceFileManifest,
  sourceGmailManifest,
  sourceGoogleDriveManifest,
  sourceManualManifest,
  sourceManifests,
  sourceSlackManifest,
  sourceWebManifest,
} from "./plugins/source-plugins.js";
export type {
  Source,
  SourceStatus,
  SourceType,
  SyncMode,
  SyncRecord,
  SyncResult,
} from "./domain/source.js";
export type {
  DatabaseConnection,
  DatabaseConnectionAuthorization,
  DatabaseConnectionAuthorizationStatus,
  DatabaseConnectionStatus,
  DatabaseDriver,
  DatabaseTableSpec,
  DatabaseTableRow,
} from "./domain/connection.js";
export type {
  DatabaseHistoryRepository,
  DatabasePrincipalKind,
  DatabaseRecordAction,
  DatabaseRecordInput,
  DatabaseRecordRow,
  DatabaseRecordSummary,
  DatabaseResultSnapshot,
  DatabaseSavedQuery,
} from "./application/database-history-ports.js";
export type { DatabaseHistoryRecordView } from "./application/database-history-service.js";
export type {
  NamespaceAccess,
  NamespacePrincipal,
} from "./application/namespace-access.js";
export type {
  DatabaseColumnInfo,
  DatabaseConnectionCleanup,
  DatabaseConnectionRepository,
  DatabaseConnectionResolver,
  DatabaseConnector,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTableInfo,
  DatabaseTestResult,
  ResolvedDatabaseConnection,
} from "./application/connection-ports.js";
export type {
  DocumentIngestPort,
  ExternalItem,
  ExternalItemDetail,
  SourceConnector,
  SourceRepository,
  SourceServiceDeps,
  SourceVersion,
  SyncServiceDeps,
} from "./application/ports.js";
export type { SourceModuleDeps, SourceModuleServices } from "./module.js";
export type {
  AuthorizerLike,
  SourceAuthenticator,
  SourceRouteDeps,
} from "./interfaces/source.routes.js";
export { registerDbBrowserRoutes } from "./interfaces/db-browser.routes.js";
export type { DbBrowserRouteDeps } from "./interfaces/db-browser.routes.js";
export { registerDatabaseRoutes } from "./interfaces/database.routes.js";
export type { DatabaseRoutesDeps } from "./interfaces/database.routes.js";
export { registerDatabaseAgentRoutes } from "./interfaces/database-agent.routes.js";
export type { DatabaseAgentRoutesDeps } from "./interfaces/database-agent.routes.js";
export type {
  DatabaseAgentDescribeInput,
  DatabaseAgentDescribeResult,
  DatabaseAgentQueryResult,
  DatabaseAgentServiceDeps,
  DatabaseAgentSqlInput,
} from "./application/database-agent-service.js";
