import type {
  DatabaseConnection,
  DatabaseConnectionAuthorization,
  DatabaseConnectionAuthorizationStatus,
  DatabaseConnectionStatus,
  DatabaseDriver,
  DatabaseTableSpec,
} from "../domain/connection.js";
import type { SourceConnector, Trx } from "./ports.js";

/**
 * Structural port for the integrations `DatabaseConnector` (Task 10); modules
 * must not import `@corekg/integrations`, so only what connections need here.
 */
export interface DatabaseTestResult {
  version: string;
  tableCount: number;
  tablesTruncated: boolean;
  elapsedMs: number;
}

export interface DatabaseTableInfo {
  name: string;
}

export interface DatabaseColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
}

export interface DatabaseQueryResult {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  rowCount: number;
  elapsedMs: number;
}

export interface DatabaseSchemaPage {
  items: DatabaseTableInfo[];
  truncated: boolean;
  offset: number;
}

export interface DatabaseConnector {
  testConnection(config: unknown): Promise<DatabaseTestResult>;
  targetFingerprint(config: unknown): Promise<string>;
  suggestName(config: unknown): Promise<string>;
  listSchemaTables(
    config: unknown,
    opts?: { search?: string; offset?: number },
  ): Promise<DatabaseSchemaPage>;
  describeTable(config: unknown, table: string): Promise<DatabaseColumnInfo[]>;
  readRows(
    config: unknown,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: (string | null)[][] }>;
  queryReadonly(config: unknown, sql: string, params?: unknown[]): Promise<DatabaseQueryResult>;
  validateReadonlyQuery?(sql: string): void;
  listTables?(
    config: unknown,
  ): Array<{ name: string; primaryKey?: string; keyColumns?: string[]; columns: string[] }>;
}

export interface DatabaseConnectionRepository {
  list(namespaceId: number): Promise<DatabaseConnection[]>;
  findById(orgId: number, namespaceId: number, id: number): Promise<DatabaseConnection | undefined>;
  findByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection | undefined>;
  insert(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      name: string;
      driver: DatabaseDriver;
      dsnRef: string;
      schemaName: string;
      allowedTables: DatabaseTableSpec[];
      lastTestOk?: boolean | null;
      lastTestedAt?: Date | null;
      createdBy: number;
    },
  ): Promise<DatabaseConnection>;
  update(
    orgId: number,
    namespaceId: number,
    id: number,
    patch: {
      name?: string;
      driver?: DatabaseDriver;
      dsnRef?: string;
      schemaName?: string;
      allowedTables?: DatabaseTableSpec[];
      status?: DatabaseConnectionStatus;
      lastTestOk?: boolean;
      lastTestedAt?: Date;
    },
  ): Promise<DatabaseConnection | undefined>;
  replaceIdentity(
    trx: Trx,
    oldId: number,
    input: {
      publicId: string;
      name: string;
      driver: DatabaseDriver;
      dsnRef: string;
      schemaName: string;
      allowedTables: DatabaseTableSpec[];
      createdBy: number;
    },
  ): Promise<DatabaseConnection>;
  softDelete(orgId: number, namespaceId: number, id: number, trx?: Trx): Promise<void>;
  insertAuthorization(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      connectionId: number;
      createdBy: number;
    },
  ): Promise<DatabaseConnectionAuthorization>;
  findAuthorization(
    orgId: number,
    namespaceId: number,
    connectionId: number,
    trx?: Trx,
  ): Promise<DatabaseConnectionAuthorization | undefined>;
  listAuthorizations(
    orgId: number,
    connectionId: number,
  ): Promise<DatabaseConnectionAuthorization[]>;
  setAuthorizationStatus(
    orgId: number,
    connectionId: number,
    namespaceId: number,
    status: DatabaseConnectionAuthorizationStatus,
    trx?: Trx,
  ): Promise<DatabaseConnectionAuthorization | undefined>;
  findAuthorizedById(
    orgId: number,
    namespaceId: number,
    id: number,
  ): Promise<DatabaseConnection | undefined>;
  findAuthorizedByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection | undefined>;
  listAuthorized(orgId: number, namespaceId: number): Promise<DatabaseConnection[]>;
}

export interface DatabaseConnectionCleanup {
  cleanupConnection(trx: Trx, connectionId: number): Promise<void>;
}

export interface ResolvedDatabaseConnection {
  dsnRef: string;
  schema: string;
  tables: DatabaseTableSpec[];
}

export interface DatabaseConnectionResolver {
  resolveForSource(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
  }): Promise<ResolvedDatabaseConnection | undefined>;
}

/** Narrows a generic connector to one that can test database connections. */
export function asDatabaseConnector(
  connector: SourceConnector | undefined,
): DatabaseConnector | undefined {
  if (connector === undefined || typeof (connector as { testConnection?: unknown }).testConnection !== "function") {
    return undefined;
  }
  return connector as unknown as DatabaseConnector;
}
