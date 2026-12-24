import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { AppError } from "@corekg/framework";
import type { DatabaseDriverAdapter } from "./database-driver.js";
import { DEFAULT_READONLY_LIMITS, validateDatabaseQuery } from "./database-query.js";
import type {
  DatabaseColumnInfo,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTestResult,
} from "./database-types.js";
import { formatDatabaseCell, validateDatabaseParams } from "./database-values.js";

const FORBIDDEN_SQLITE =
  /\b(attach|detach|pragma|vacuum|reindex|load_extension|begin|commit|rollback|savepoint|release)\b/i;

function fail(message = "query_failed", code = "query_failed", status = 400): never {
  throw new AppError(code, status, message);
}

function mapError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : "";
  if (/readonly|read-only/i.test(message)) {
    return new AppError("read_only_statement", 400, "read_only_statement");
  }
  if (/database is locked|busy/i.test(message)) {
    return new AppError("query_timeout", 408, "query_timeout");
  }
  return new AppError("query_failed", 400, "query_failed");
}

export function resolveSqlitePath(dsn: string): string {
  let path = dsn;
  if (dsn.startsWith("sqlite:")) {
    const rest = dsn.slice("sqlite:".length);
    if (rest.startsWith("//")) {
      try {
        path = new URL(dsn).pathname;
      } catch {
        fail("sqlite_path_must_be_absolute_existing_file", "invalid_argument");
      }
    } else {
      path = rest;
    }
  }
  if (!isAbsolute(path) || !existsSync(path)) {
    fail("sqlite_path_must_be_absolute_existing_file", "invalid_argument");
  }
  let stats;
  try {
    stats = statSync(path);
  } catch {
    fail("sqlite_path_must_be_absolute_existing_file", "invalid_argument");
  }
  if (!stats.isFile()) {
    fail("sqlite_path_must_be_absolute_existing_file", "invalid_argument");
  }
  return path;
}

function openDatabase(target: DatabaseEngineTarget, readOnly: boolean): DatabaseSync {
  const path = resolveSqlitePath(target.dsn);
  try {
    const db = new DatabaseSync(path, { readOnly });
    // Internal session settings only; user PRAGMA statements are rejected.
    db.exec("PRAGMA trusted_schema = OFF");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 15000");
    return db;
  } catch (error) {
    throw mapError(error);
  }
}

function assertSingleStatement(sql: string): string {
  const trimmed = sql.trim();
  if (trimmed === "" || Buffer.byteLength(trimmed) > DEFAULT_READONLY_LIMITS.maxSqlBytes) {
    fail("invalid_query", "invalid_query");
  }
  const withoutTrailing = trimmed.replace(/;\s*$/, "");
  if (withoutTrailing.includes(";")) {
    fail("invalid_query", "invalid_query");
  }
  if (trimmed.includes("--") || trimmed.includes("/*") || trimmed.includes("*/")) {
    fail("invalid_query", "invalid_query");
  }
  if (FORBIDDEN_SQLITE.test(withoutTrailing)) {
    fail("read_only_statement", "read_only_statement");
  }
  return withoutTrailing;
}

function bindParams(params: unknown): SQLInputValue[] {
  return validateDatabaseParams(params) as SQLInputValue[];
}

function elapsedSince(start: number): number {
  return Math.max(0, Math.round(performance.now() - start));
}

function collectRows(
  stmt: StatementSync,
  params: SQLInputValue[],
  driver: DatabaseEngineTarget["driver"],
  limits: { maxRows: number; maxBytes: number } = DEFAULT_READONLY_LIMITS,
): { rows: (string | null)[][]; truncated: boolean } {
  const rows: (string | null)[][] = [];
  let bytes = 0;
  let truncated = false;
  const iterator = stmt.iterate(...params);
  for (const raw of iterator) {
    if (rows.length >= limits.maxRows) {
      truncated = true;
      break;
    }
    // node:sqlite returns arrays only when setReturnArrays(true) succeeded.
    const values = Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>);
    const cells = values.map((value) => formatDatabaseCell(value, driver));
    const size = Buffer.byteLength(JSON.stringify(cells));
    if (bytes + size > limits.maxBytes) {
      truncated = true;
      break;
    }
    bytes += size;
    rows.push(cells);
  }
  return { rows, truncated };
}

function prepare(db: DatabaseSync, sql: string): StatementSync {
  try {
    const stmt = db.prepare(sql);
    stmt.setReturnArrays(true);
    stmt.setReadBigInts(true);
    return stmt;
  } catch (error) {
    throw mapError(error);
  }
}

export async function runSqliteQuery(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
  limits: { maxRows: number; maxBytes: number } = DEFAULT_READONLY_LIMITS,
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const sql = assertSingleStatement(input.sql);
  validateDatabaseQuery(sql, target.allowedTables.length === 0 ? null : target.allowedTables);
  const params = bindParams(input.params);
  const db = openDatabase(target, true);
  try {
    const stmt = prepare(db, sql);
    const columns = stmt.columns().map((column) => column.name);
    if (columns.length === 0) {
      fail("read_only_statement", "read_only_statement");
    }
    const { rows, truncated } = collectRows(stmt, params, target.driver, limits);
    return {
      columns,
      rows,
      truncated,
      rowCount: rows.length,
      elapsedMs: elapsedSince(start),
    };
  } catch (error) {
    throw mapError(error);
  } finally {
    db.close();
  }
}

export async function runSqliteExecute(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const sql = assertSingleStatement(input.sql);
  const params = bindParams(input.params);
  const db = openDatabase(target, false);
  try {
    db.exec("begin immediate");
    const stmt = prepare(db, sql);
    const columns = stmt.columns().map((column) => column.name);
    let rows: (string | null)[][] = [];
    let truncated = false;
    let affected = 0;
    if (columns.length > 0) {
      const collected = collectRows(stmt, params, target.driver);
      rows = collected.rows;
      truncated = collected.truncated;
      const changes = db.prepare("select changes() as changes").get() as
        | { changes?: number | bigint }
        | undefined;
      affected = Number(changes?.changes ?? 0);
    } else {
      const result = stmt.run(...params);
      affected = Number(result.changes ?? 0);
    }
    db.exec("commit");
    return {
      columns,
      rows,
      truncated,
      rowCount: rows.length,
      elapsedMs: elapsedSince(start),
      affected,
    };
  } catch (error) {
    try {
      db.exec("rollback");
    } catch {
      // transaction may not have started
    }
    throw mapError(error);
  } finally {
    db.close();
  }
}

export async function describeSqliteTables(
  target: DatabaseEngineTarget,
  opts: { search?: string; offset?: number } = {},
): Promise<DatabaseSchemaPage> {
  const offset = opts.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0) {
    fail("invalid_offset", "invalid_argument");
  }
  if (opts.search !== undefined && opts.search.length > 1024) {
    fail("invalid_argument", "invalid_argument");
  }
  const db = openDatabase(target, true);
  try {
    const conditions = ["type IN ('table', 'view')", "name NOT LIKE 'sqlite_%'"];
    const params: SQLInputValue[] = [];
    if (opts.search !== undefined && opts.search !== "") {
      conditions.push("lower(name) LIKE '%' || lower(?) || '%'");
      params.push(opts.search);
    }
    if (target.allowedTables.length > 0) {
      conditions.push(`name IN (${target.allowedTables.map(() => "?").join(", ")})`);
      params.push(...target.allowedTables);
    }
    const limit = DEFAULT_READONLY_LIMITS.maxRows + 1;
    const rows = db
      .prepare(
        `select name from sqlite_schema where ${conditions.join(" and ")} order by name limit ? offset ?`,
      )
      .all(...params, limit, offset) as Array<{ name?: unknown }>;
    const truncated = rows.length > DEFAULT_READONLY_LIMITS.maxRows;
    return {
      items: rows
        .slice(0, DEFAULT_READONLY_LIMITS.maxRows)
        .map((row) => ({ name: String(row.name) })),
      truncated,
      offset,
    };
  } catch (error) {
    throw mapError(error);
  } finally {
    db.close();
  }
}

export async function describeSqliteColumns(
  target: DatabaseEngineTarget,
  table: string,
): Promise<DatabaseColumnInfo[]> {
  if (target.allowedTables.length > 0 && !target.allowedTables.includes(table)) {
    fail("table_not_allowed", "table_not_allowed");
  }
  const db = openDatabase(target, true);
  try {
    const exists = db
      .prepare("select 1 as ok from sqlite_schema where type in ('table','view') and name = ?")
      .get(table);
    if (exists === undefined) {
      fail("table_not_allowed", "table_not_allowed");
    }
    const rows = db
      .prepare(
        'select name, type, "notnull", pk from pragma_table_info(?) order by cid',
      )
      .all(table) as Array<{
      name?: unknown;
      type?: unknown;
      notnull?: unknown;
      pk?: unknown;
    }>;
    return rows.map((row) => {
      const pk = Number(row.pk ?? 0) > 0;
      const notnull = Number(row.notnull ?? 0) !== 0;
      return {
        name: String(row.name),
        dataType: String(row.type ?? ""),
        nullable: !notnull && !pk,
        primaryKey: pk,
      };
    });
  } catch (error) {
    throw mapError(error);
  } finally {
    db.close();
  }
}

export async function readSqliteTableRows(
  target: DatabaseEngineTarget,
  table: string,
  offset: number,
  limit: number,
): Promise<{ columns: string[]; rows: (string | null)[][] }> {
  if (!Number.isInteger(offset) || offset < 0) {
    fail("invalid_offset", "invalid_argument");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > DEFAULT_READONLY_LIMITS.maxRows) {
    fail("limit_must_be_1_to_200", "invalid_argument");
  }
  if (target.allowedTables.length > 0 && !target.allowedTables.includes(table)) {
    fail("table_not_allowed", "table_not_allowed");
  }
  const db = openDatabase(target, true);
  try {
    const exists = db
      .prepare("select 1 as ok from sqlite_schema where type in ('table','view') and name = ?")
      .get(table);
    if (exists === undefined) {
      fail("table_not_allowed", "table_not_allowed");
    }
    const quoted = `"${table.replace(/"/g, '""')}"`;
    const stmt = db.prepare(`select * from ${quoted} limit ? offset ?`);
    stmt.setReturnArrays(true);
    stmt.setReadBigInts(true);
    const columns = stmt.columns().map((column) => column.name);
    const rows = (stmt.all(limit, offset) as unknown as unknown[][]).map((values) =>
      values.map((value) => formatDatabaseCell(value, target.driver)),
    );
    return { columns, rows };
  } catch (error) {
    throw mapError(error);
  } finally {
    db.close();
  }
}

export async function testSqliteEngine(target: DatabaseEngineTarget): Promise<DatabaseTestResult> {
  const start = performance.now();
  const db = openDatabase(target, true);
  try {
    const versionRow = db.prepare("select sqlite_version() as version").get() as
      | { version?: unknown }
      | undefined;
    const countRow = db
      .prepare(
        "select count(*) as c from sqlite_schema where type = 'table' and name not like 'sqlite_%'",
      )
      .get() as { c?: unknown } | undefined;
    const total = Number(countRow?.c ?? 0);
    const max = DEFAULT_READONLY_LIMITS.maxRows;
    return {
      version: `SQLite ${String(versionRow?.version ?? "")}`.trim(),
      tableCount: Math.min(total, max),
      tablesTruncated: total > max,
      elapsedMs: elapsedSince(start),
    };
  } catch (error) {
    throw mapError(error);
  } finally {
    db.close();
  }
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

export const sqliteDatabaseDriverAdapter: DatabaseDriverAdapter = {
  driver: "sqlite",
  dsnSchemes: [],
  matchesDsn: (dsn) => isAbsolute(dsn) || dsn.startsWith("sqlite:"),
  selfValidatesSql: true,
  quoteIdentifier,
  placeholder: () => "?",
  fingerprintMaterial: (target) =>
    `sqlite|${resolveSqlitePath(target.dsn)}|${target.schema}`,
  runQuery: runSqliteQuery,
  runExecute: runSqliteExecute,
  describeTables: describeSqliteTables,
  describeColumns: describeSqliteColumns,
  readRows: readSqliteTableRows,
  test: testSqliteEngine,
  close: async () => undefined,
};
