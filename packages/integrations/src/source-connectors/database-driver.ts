import { AppError } from "@corekg/framework";
import type {
  DatabaseColumnInfo,
  DatabaseDriver,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTestResult,
} from "./database-types.js";

export interface DatabaseQueryInput {
  sql: string;
  params?: unknown;
}

export interface DatabaseRowLimits {
  maxRows: number;
  maxBytes: number;
}

export interface DatabaseRowPage {
  columns: string[];
  rows: (string | null)[][];
}

export interface DatabaseDriverAdapter {
  readonly driver: DatabaseDriver;
  readonly dsnSchemes: readonly string[];
  matchesDsn?(dsn: string): boolean;
  readonly selfValidatesSql?: boolean;
  quoteIdentifier(identifier: string): string;
  placeholder(position: number): string;
  fingerprintMaterial(target: DatabaseEngineTarget): string;
  runQuery(
    target: DatabaseEngineTarget,
    input: DatabaseQueryInput,
    limits?: DatabaseRowLimits,
  ): Promise<DatabaseQueryResult>;
  runExecute(
    target: DatabaseEngineTarget,
    input: DatabaseQueryInput,
  ): Promise<DatabaseQueryResult>;
  describeTables(
    target: DatabaseEngineTarget,
    opts?: { search?: string; offset?: number },
  ): Promise<DatabaseSchemaPage>;
  describeColumns(
    target: DatabaseEngineTarget,
    table: string,
  ): Promise<DatabaseColumnInfo[]>;
  readRows(
    target: DatabaseEngineTarget,
    table: string,
    offset: number,
    limit: number,
  ): Promise<DatabaseRowPage>;
  test(target: DatabaseEngineTarget): Promise<DatabaseTestResult>;
  close(): Promise<void>;
}

const adapters = new Map<DatabaseDriver, DatabaseDriverAdapter>();

export function registerDatabaseDriverAdapter(adapter: DatabaseDriverAdapter): void {
  adapters.set(adapter.driver, adapter);
}

export function registeredDatabaseDriverAdapters(): readonly DatabaseDriverAdapter[] {
  return [...adapters.values()];
}

export function databaseDriverAdapter(driver: DatabaseDriver): DatabaseDriverAdapter {
  const adapter = adapters.get(driver);
  if (adapter === undefined) {
    throw new AppError("invalid_argument", 400, "unsupported_database_driver");
  }
  return adapter;
}

const PASSWORD_QUERY_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "sslpassword",
  "sslpasswordcallback",
]);

/** Stable non-secret material for URL-based drivers (password query keys excluded). */
export function urlFingerprintMaterial(target: DatabaseEngineTarget): string {
  const url = new URL(target.dsn);
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  const protocol = scheme === "postgresql" ? "postgres" : scheme;
  const sorted = [...url.searchParams.entries()]
    .filter(([key]) => !PASSWORD_QUERY_KEYS.has(key.toLowerCase()))
    .sort(([a], [b]) => a.localeCompare(b));
  const params = sorted.map(([key, value]) => `${key}=${value}`).join("&");
  return [
    target.driver,
    protocol,
    url.hostname,
    url.port,
    url.pathname,
    decodeURIComponent(url.username),
    target.schema,
    params,
  ].join("|");
}
