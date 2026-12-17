import { createHash } from "node:crypto";
import {
  describeMysqlColumns,
  describeMysqlTables,
  readMysqlTableRows,
  runMysqlExecute,
  runMysqlQuery,
  testMysqlEngine,
} from "./database-mysql.js";
import {
  describePgColumns,
  describePgTables,
  readPgTableRows,
  runPgExecute,
  runPgQuery,
  testPgEngine,
} from "./database-pg.js";
import { assertSingleSqlStatement, validateDatabaseQuery } from "./database-query.js";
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

function readonlyWhitelist(target: DatabaseEngineTarget): readonly string[] | null {
  return target.allowedTables.length === 0 ? null : target.allowedTables;
}

export async function runDatabaseQuery(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
  limits?: { maxRows: number; maxBytes: number },
): Promise<DatabaseQueryResult> {
  if (target.driver === "sqlite") return runSqliteQuery(target, input, limits);
  validateDatabaseQuery(input.sql, readonlyWhitelist(target));
  if (target.driver === "postgres") return runPgQuery(target, input, limits);
  return runMysqlQuery(target, input, limits);
}

export async function runDatabaseExecute(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
): Promise<DatabaseQueryResult> {
  if (target.driver === "sqlite") return runSqliteExecute(target, input);
  assertSingleSqlStatement(input.sql);
  if (target.driver === "postgres") return runPgExecute(target, input);
  return runMysqlExecute(target, input);
}

export async function describeDatabaseTables(
  target: DatabaseEngineTarget,
  opts: { search?: string; offset?: number } = {},
): Promise<DatabaseSchemaPage> {
  if (target.driver === "sqlite") return describeSqliteTables(target, opts);
  if (target.driver === "postgres") return describePgTables(target, opts);
  return describeMysqlTables(target, opts);
}

export async function describeDatabaseColumns(
  target: DatabaseEngineTarget,
  table: string,
): Promise<DatabaseColumnInfo[]> {
  if (target.driver === "sqlite") return describeSqliteColumns(target, table);
  if (target.driver === "postgres") return describePgColumns(target, table);
  return describeMysqlColumns(target, table);
}

export async function readDatabaseTableRows(
  target: DatabaseEngineTarget,
  table: string,
  offset: number,
  limit: number,
): Promise<{ columns: string[]; rows: (string | null)[][] }> {
  if (target.driver === "sqlite") return readSqliteTableRows(target, table, offset, limit);
  if (target.driver === "postgres") {
    return readPgTableRows(target, table, offset, limit);
  }
  return readMysqlTableRows(target, table, offset, limit, target.driver);
}

export async function testDatabaseEngine(
  target: DatabaseEngineTarget,
): Promise<DatabaseTestResult> {
  if (target.driver === "sqlite") return testSqliteEngine(target);
  if (target.driver === "postgres") return testPgEngine(target);
  return testMysqlEngine(target);
}
