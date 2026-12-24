import { apiSourceConnector } from "./api.js";
import { businessRecordSourceConnector } from "./business-record.js";
import { confluenceSourceConnector } from "./confluence.js";
import { databaseSourceConnector } from "./database.js";
import { fileSourceConnector } from "./file.js";
import { gmailSourceConnector } from "./gmail.js";
import { googleDriveSourceConnector } from "./google-drive.js";
import { manualSourceConnector } from "./manual.js";
import { slackSourceConnector } from "./slack.js";
import { webSourceConnector } from "./web.js";
import type { SourceConnector, SourceConnectorType } from "./types.js";

export function createSourceConnectors(
  extra: SourceConnector[] = [],
): Map<SourceConnectorType, SourceConnector> {
  const connectors = new Map<SourceConnectorType, SourceConnector>();
  for (const connector of [
    fileSourceConnector,
    manualSourceConnector,
    webSourceConnector,
    apiSourceConnector,
    businessRecordSourceConnector,
    databaseSourceConnector,
    confluenceSourceConnector,
    googleDriveSourceConnector,
    gmailSourceConnector,
    slackSourceConnector,
    ...extra,
  ]) {
    connectors.set(connector.type, connector);
  }
  return connectors;
}

export { apiSourceConnector } from "./api.js";
export { businessRecordSourceConnector } from "./business-record.js";
export {
  confluenceSourceConnector,
  createConfluenceSourceConnector,
} from "./confluence.js";
export { createGmailSourceConnector, gmailSourceConnector } from "./gmail.js";
export {
  createGoogleDriveSourceConnector,
  googleDriveSourceConnector,
} from "./google-drive.js";
export { createSlackSourceConnector, slackSourceConnector } from "./slack.js";
export {
  closeDatabaseConnectionPools,
  createDatabaseConnector,
  databaseConfigOf,
  databaseSourceConnector,
  DEFAULT_READONLY_LIMITS,
  truncateRows,
  validateDatabaseConfigShape,
} from "./database.js";
export { validateDatabaseQuery } from "./database-query.js";
export {
  databaseDriverAdapter,
  registerDatabaseDriverAdapter,
  registeredDatabaseDriverAdapters,
} from "./database-driver.js";
export type {
  DatabaseDriverAdapter,
  DatabaseQueryInput,
  DatabaseRowLimits,
  DatabaseRowPage,
} from "./database-driver.js";
export {
  databaseDriverForDsn,
  closeDatabaseDriverPools,
} from "./database-drivers.js";
export { bindClickHouseQuery } from "./database-clickhouse.js";
export {
  databaseTargetFingerprint,
  describeDatabaseColumns,
  describeDatabaseTables,
  readDatabaseTableRows,
  runDatabaseExecute,
  runDatabaseQuery,
  testDatabaseEngine,
} from "./database-engine.js";
export { formatDatabaseCell, validateDatabaseParams } from "./database-values.js";
export type {
  DatabaseConfig,
  DatabaseConnector,
  DatabaseSourceSpec,
  DatabaseTableConfig,
  ReadonlyQueryResult,
} from "./database.js";
export type {
  DatabaseColumnInfo,
  DatabaseDriver,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTableInfo,
  DatabaseTestResult,
} from "./database-types.js";
export { fileSourceConnector } from "./file.js";
export { manualSourceConnector } from "./manual.js";
export { fetchPublicUrl, webSourceConnector } from "./web.js";
export type {
  SourceConnector,
  SourceConnectorType,
  SourceItem,
  SourceItemDetail,
  SourceTransport,
} from "./types.js";
