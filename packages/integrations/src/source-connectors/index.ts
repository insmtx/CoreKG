import { apiSourceConnector } from "./api.js";
import { businessRecordSourceConnector } from "./business-record.js";
import { databaseSourceConnector } from "./database.js";
import { fileSourceConnector } from "./file.js";
import { manualSourceConnector } from "./manual.js";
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
    ...extra,
  ]) {
    connectors.set(connector.type, connector);
  }
  return connectors;
}

export { apiSourceConnector } from "./api.js";
export { businessRecordSourceConnector } from "./business-record.js";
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
export type {
  DatabaseConfig,
  DatabaseConnector,
  DatabaseSourceSpec,
  DatabaseTableConfig,
  ReadonlyQueryResult,
} from "./database.js";
export { fileSourceConnector } from "./file.js";
export { manualSourceConnector } from "./manual.js";
export { fetchPublicUrl, webSourceConnector } from "./web.js";
export type { SourceConnector, SourceConnectorType, SourceItem } from "./types.js";
