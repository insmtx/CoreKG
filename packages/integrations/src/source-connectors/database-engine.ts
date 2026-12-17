import { createHash } from "node:crypto";
import { AppError } from "@corekg/framework";
import {
  describeSqliteColumns,
  describeSqliteTables,
  readSqliteTableRows,
  resolveSqlitePath,
  runSqliteExecute,
  runSqliteQuery,
  testSqliteEngine,
} from "./database-sqlite.js";
import type {
  DatabaseColumnInfo,
  DatabaseDriver,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTestResult,
} from "./database-types.js";

export type {
  DatabaseColumnInfo,
  DatabaseDriver,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTableInfo,
  DatabaseTestResult,
} from "./database-types.js";

const PASSWORD_QUERY_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "sslpassword",
  "sslpasswordcallback",
]);

/** Stable hash of non-secret connection target parts. */
export async function databaseTargetFingerprint(
  target: DatabaseEngineTarget,
): Promise<string> {
  let material: string;
  if (target.driver === "sqlite") {
    material = `sqlite|${resolveSqlitePath(target.dsn)}|${target.schema}`;
  } else {
    const url = new URL(target.dsn);
    const scheme = url.protocol.slice(0, -1).toLowerCase();
    const protocol = scheme === "postgresql" ? "postgres" : scheme;
    const sorted = [...url.searchParams.entries()]
      .filter(([key]) => !PASSWORD_QUERY_KEYS.has(key.toLowerCase()))
      .sort(([a], [b]) => a.localeCompare(b));
    const params = sorted.map(([key, value]) => `${key}=${value}`).join("&");
    material = [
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
  return createHash("sha256").update(material).digest("hex");
}

function unsupported(driver: DatabaseDriver): never {
  throw new AppError("connection_failed", 400, `unsupported_driver_${driver}`);
}

export async function runDatabaseQuery(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
): Promise<DatabaseQueryResult> {
  if (target.driver === "sqlite") return runSqliteQuery(target, input);
  return unsupported(target.driver);
}

export async function runDatabaseExecute(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
): Promise<DatabaseQueryResult> {
  if (target.driver === "sqlite") return runSqliteExecute(target, input);
  return unsupported(target.driver);
}

export async function describeDatabaseTables(
  target: DatabaseEngineTarget,
  opts: { search?: string; offset?: number } = {},
): Promise<DatabaseSchemaPage> {
  if (target.driver === "sqlite") return describeSqliteTables(target, opts);
  return unsupported(target.driver);
}

export async function describeDatabaseColumns(
  target: DatabaseEngineTarget,
  table: string,
): Promise<DatabaseColumnInfo[]> {
  if (target.driver === "sqlite") return describeSqliteColumns(target, table);
  return unsupported(target.driver);
}

export async function readDatabaseTableRows(
  target: DatabaseEngineTarget,
  table: string,
  offset: number,
  limit: number,
): Promise<{ columns: string[]; rows: (string | null)[][] }> {
  if (target.driver === "sqlite") return readSqliteTableRows(target, table, offset, limit);
  return unsupported(target.driver);
}

export async function testDatabaseEngine(
  target: DatabaseEngineTarget,
): Promise<DatabaseTestResult> {
  if (target.driver === "sqlite") return testSqliteEngine(target);
  return unsupported(target.driver);
}
