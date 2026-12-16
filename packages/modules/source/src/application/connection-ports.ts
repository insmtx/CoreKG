import type {
  DatabaseConnection,
  DatabaseConnectionStatus,
  DatabaseDriver,
  DatabaseTableSpec,
} from "../domain/connection.js";
import type { SourceConnector, Trx } from "./ports.js";

/**
 * Structural port for the integrations `DatabaseConnector` (Task 10); modules
 * must not import `@corekg/integrations`, so only what connections need here.
 */
export interface DatabaseConnector {
  testConnection(config: unknown): Promise<void>;
  listTables?(config: unknown): Array<{ name: string; primaryKey: string; columns: string[] }>;
  readRows?(
    config: unknown,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: string[][] }>;
  queryReadonly?(
    config: unknown,
    sql: string,
    params?: unknown[],
  ): Promise<{ columns: string[]; rows: string[][]; truncated: boolean }>;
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
      createdBy: number;
    },
  ): Promise<DatabaseConnection>;
  update(
    orgId: number,
    namespaceId: number,
    id: number,
    patch: {
      name?: string;
      dsnRef?: string;
      schemaName?: string;
      allowedTables?: DatabaseTableSpec[];
      status?: DatabaseConnectionStatus;
    },
  ): Promise<DatabaseConnection | undefined>;
  softDelete(orgId: number, namespaceId: number, id: number): Promise<void>;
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
