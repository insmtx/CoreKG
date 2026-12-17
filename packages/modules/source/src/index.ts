export { createSourceModule, createSourceSyncService } from "./module.js";
export {
  SourceService,
  SYNC_JOB_TYPE,
  SYNC_QUEUE,
  effectiveSourceConfig,
} from "./application/source-service.js";
export { SyncService } from "./application/sync-service.js";
export { DatabaseConnectionService } from "./application/connection-service.js";
export { asDatabaseConnector } from "./application/connection-ports.js";
export { PostgresDatabaseConnectionRepository } from "./infrastructure/postgres-connection.repository.js";
export { PostgresSourceRepository } from "./infrastructure/postgres-source.repository.js";
export {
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
  sourceDatabaseManifest,
  sourceFileManifest,
  sourceManualManifest,
  sourceManifests,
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
  DatabaseConnectionStatus,
  DatabaseDriver,
  DatabaseTableSpec,
  DatabaseTableRow,
} from "./domain/connection.js";
export type {
  DatabaseColumnInfo,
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
  SourceConnector,
  SourceRepository,
  SourceServiceDeps,
  SourceVersion,
  SyncServiceDeps,
} from "./application/ports.js";
export type { SourceModuleDeps } from "./module.js";
export type {
  AuthorizerLike,
  SourceAuthenticator,
  SourceRouteDeps,
} from "./interfaces/source.routes.js";
export { registerDbBrowserRoutes } from "./interfaces/db-browser.routes.js";
export type { DbBrowserRouteDeps } from "./interfaces/db-browser.routes.js";
export { registerDatabaseRoutes } from "./interfaces/database.routes.js";
export type { DatabaseRoutesDeps } from "./interfaces/database.routes.js";
