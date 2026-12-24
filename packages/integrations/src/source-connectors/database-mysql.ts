import mysql from "mysql2/promise";
import { AppError } from "@corekg/framework";
import type { DatabaseDriverAdapter } from "./database-driver.js";
import { urlFingerprintMaterial } from "./database-driver.js";
import { DEFAULT_READONLY_LIMITS } from "./database-query.js";
import type {
  DatabaseColumnInfo,
  DatabaseDriver,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTestResult,
} from "./database-types.js";
import {
  formatDatabaseCell,
  formatDatabaseRows,
  validateDatabaseParams,
} from "./database-values.js";

const mysqlPools = new Map<string, mysql.Pool>();

export function mysqlPoolOf(dsn: string): mysql.Pool {
  const existing = mysqlPools.get(dsn);
  if (existing !== undefined) {
    return existing;
  }
  const url = new URL(dsn);
  const pool = mysql.createPool({
    host: url.hostname,
    port: url.port === "" ? 3306 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")),
    waitForConnections: true,
    connectionLimit: 4,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    multipleStatements: false,
  });
  mysqlPools.set(dsn, pool);
  return pool;
}

export async function closeMysqlPools(): Promise<void> {
  const pools = [...mysqlPools.values()];
  mysqlPools.clear();
  await Promise.allSettled(pools.map((pool) => pool.end()));
}

function mapMysqlError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  const message = error instanceof Error ? error.message : "";
  if (
    code === "ER_QUERY_TIMEOUT" ||
    code === 3024 ||
    code === 1969 ||
    /timeout/i.test(message)
  ) {
    return new AppError("query_timeout", 408, "query_timeout");
  }
  if (
    code === "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION" ||
    code === 1792 ||
    /read-only transaction/i.test(message)
  ) {
    return new AppError("read_only_statement", 400, "read_only_statement");
  }
  if (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "ER_ACCESS_DENIED_ERROR" ||
    code === "ER_BAD_DB_ERROR" ||
    code === "PROTOCOL_CONNECTION_LOST"
  ) {
    return new AppError("connection_failed", 400, "connection_failed");
  }
  return new AppError("query_failed", 400, "query_failed");
}

function elapsedSince(start: number): number {
  return Math.max(0, Math.round(performance.now() - start));
}

function quoteIdentifier(value: string): string {
  return `\`${value.replace(/`/g, "``")}\``;
}

function schemaOf(target: DatabaseEngineTarget): string {
  if (target.schema !== "") return target.schema;
  try {
    return decodeURIComponent(new URL(target.dsn).pathname.replace(/^\//, ""));
  } catch {
    return "";
  }
}

async function setSessionTimeout(
  connection: mysql.PoolConnection,
  target: DatabaseEngineTarget,
  enabled: boolean,
): Promise<void> {
  if (target.driver === "mariadb") {
    await connection.query(
      enabled ? "set session max_statement_time = 15" : "set session max_statement_time = 0",
    );
  } else {
    await connection.query(
      enabled ? "set session max_execution_time = 15000" : "set session max_execution_time = 0",
    );
  }
}

async function withMysqlConnection<T>(
  target: DatabaseEngineTarget,
  readOnly: boolean,
  fn: (connection: mysql.PoolConnection) => Promise<T>,
): Promise<T> {
  const pool = mysqlPoolOf(target.dsn);
  let connection: mysql.PoolConnection;
  try {
    connection = await pool.getConnection();
  } catch (error) {
    throw mapMysqlError(error);
  }
  let broken = false;
  try {
    await setSessionTimeout(connection, target, true);
    await connection.query(readOnly ? "start transaction read only" : "start transaction");
    const result = await fn(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      broken = true;
    }
    throw mapMysqlError(error);
  } finally {
    if (!broken) {
      try {
        await setSessionTimeout(connection, target, false);
      } catch {
        broken = true;
      }
    }
    if (broken) {
      connection.destroy();
    } else {
      connection.release();
    }
  }
}

export async function runMysqlQuery(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
  limits?: { maxRows: number; maxBytes: number },
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const params = validateDatabaseParams(input.params);
  return withMysqlConnection(target, true, async (connection) => {
    let rows: unknown;
    let fields: Array<{ name?: string }> | undefined;
    try {
      [rows, fields] = await connection.execute(
        { sql: input.sql, rowsAsArray: true },
        params as (string | number | bigint | boolean | null)[],
      );
    } catch (error) {
      throw mapMysqlError(error);
    }
    const columns = (fields ?? []).map((field) => String(field.name ?? ""));
    if (columns.length === 0) {
      throw new AppError("read_only_statement", 400, "read_only_statement");
    }
    const rawRows = Array.isArray(rows) ? (rows as unknown[][]) : [];
    const formatted = formatDatabaseRows(rawRows, target.driver, limits);
    return {
      columns,
      rows: formatted.rows,
      truncated: formatted.truncated,
      rowCount: formatted.rows.length,
      elapsedMs: elapsedSince(start),
    };
  });
}

export async function runMysqlExecute(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const params = validateDatabaseParams(input.params);
  return withMysqlConnection(target, false, async (connection) => {
    let rows: unknown;
    let fields: Array<{ name?: string }> | undefined;
    try {
      [rows, fields] = await connection.execute(
        { sql: input.sql, rowsAsArray: true },
        params as (string | number | bigint | boolean | null)[],
      );
    } catch (error) {
      throw mapMysqlError(error);
    }
    const columns = (fields ?? []).map((field) => String(field.name ?? ""));
    const rawRows = Array.isArray(rows) ? (rows as unknown[][]) : [];
    const formatted = formatDatabaseRows(rawRows, target.driver);
    const header = rows as { affectedRows?: unknown } | null;
    const affected =
      !Array.isArray(rows) && header !== null && typeof header === "object"
        ? Number(header.affectedRows ?? 0)
        : formatted.rows.length;
    return {
      columns,
      rows: formatted.rows,
      truncated: formatted.truncated,
      rowCount: formatted.rows.length,
      elapsedMs: elapsedSince(start),
      affected,
    };
  });
}

export async function describeMysqlTables(
  target: DatabaseEngineTarget,
  opts: { search?: string; offset?: number } = {},
): Promise<DatabaseSchemaPage> {
  const offset = opts.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new AppError("invalid_argument", 400, "invalid_offset");
  }
  if (opts.search !== undefined && opts.search.length > 1024) {
    throw new AppError("invalid_argument", 400, "invalid_argument");
  }
  return withMysqlConnection(target, true, async (connection) => {
    const conditions = ["table_schema = ?", "table_type IN ('BASE TABLE', 'VIEW')"];
    const values: unknown[] = [schemaOf(target)];
    if (opts.search !== undefined && opts.search !== "") {
      conditions.push("lower(table_name) LIKE concat('%', lower(?), '%')");
      values.push(opts.search);
    }
    if (target.allowedTables.length > 0) {
      conditions.push(`table_name IN (${target.allowedTables.map(() => "?").join(", ")})`);
      values.push(...target.allowedTables);
    }
    values.push(DEFAULT_READONLY_LIMITS.maxRows + 1, offset);
    const [rows] = await connection.query(
      `select table_name as name from information_schema.tables
        where ${conditions.join(" and ")}
        order by table_name limit ? offset ?`,
      values,
    );
    const list = rows as Array<{ name: string }>;
    const truncated = list.length > DEFAULT_READONLY_LIMITS.maxRows;
    return {
      items: list
        .slice(0, DEFAULT_READONLY_LIMITS.maxRows)
        .map((row) => ({ name: row.name })),
      truncated,
      offset,
    };
  });
}

export async function describeMysqlColumns(
  target: DatabaseEngineTarget,
  table: string,
): Promise<DatabaseColumnInfo[]> {
  if (target.allowedTables.length > 0 && !target.allowedTables.includes(table)) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  return withMysqlConnection(target, true, async (connection) => {
    const [rows] = await connection.query(
      `select c.column_name as name, c.data_type as data_type, c.is_nullable as is_nullable,
        (k.column_name is not null) as is_pk
        from information_schema.columns c
        left join information_schema.key_column_usage k
          on k.table_schema = c.table_schema
          and k.table_name = c.table_name
          and k.column_name = c.column_name
          and k.constraint_name = 'PRIMARY'
        where c.table_schema = ? and c.table_name = ?
        order by c.ordinal_position`,
      [schemaOf(target), table],
    );
    const list = rows as Array<{
      name: string;
      data_type: string;
      is_nullable: string;
      is_pk: number | boolean;
    }>;
    if (list.length === 0) {
      throw new AppError("table_not_allowed", 400, "table_not_allowed");
    }
    return list.map((row) => ({
      name: row.name,
      dataType: row.data_type,
      nullable: row.is_nullable === "YES",
      primaryKey: Number(row.is_pk) > 0,
    }));
  });
}

export async function readMysqlTableRows(
  target: DatabaseEngineTarget,
  table: string,
  offset: number,
  limit: number,
  driver: DatabaseDriver,
): Promise<{ columns: string[]; rows: (string | null)[][] }> {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new AppError("invalid_argument", 400, "invalid_offset");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > DEFAULT_READONLY_LIMITS.maxRows) {
    throw new AppError("invalid_argument", 400, "limit_must_be_1_to_200");
  }
  if (target.allowedTables.length > 0 && !target.allowedTables.includes(table)) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  return withMysqlConnection(target, true, async (connection) => {
    const [existsRows] = await connection.query(
      `select 1 as ok from information_schema.tables
        where table_schema = ? and table_name = ? and table_type in ('BASE TABLE', 'VIEW')`,
      [schemaOf(target), table],
    );
    if ((existsRows as unknown[]).length === 0) {
      throw new AppError("table_not_allowed", 400, "table_not_allowed");
    }
    let rows: unknown;
    let fields: Array<{ name?: string }> | undefined;
    try {
      [rows, fields] = await connection.execute(
        {
          sql: `select * from ${quoteIdentifier(schemaOf(target))}.${quoteIdentifier(table)} limit ? offset ?`,
          rowsAsArray: true,
        },
        [limit, offset],
      );
    } catch (error) {
      throw mapMysqlError(error);
    }
    const columns = (fields ?? []).map((field) => String(field.name ?? ""));
    const rawRows = Array.isArray(rows) ? (rows as unknown[][]) : [];
    return {
      columns,
      rows: rawRows.map((values) =>
        values.map((value) => formatDatabaseCell(value, driver)),
      ),
    };
  });
}

export async function testMysqlEngine(target: DatabaseEngineTarget): Promise<DatabaseTestResult> {
  const start = performance.now();
  const version = await withMysqlConnection(target, true, async (connection) => {
    const [rows] = await connection.query("select version() as version");
    return String((rows as Array<{ version?: unknown }>)[0]?.version ?? "");
  });
  const tables = await describeMysqlTables(target, {});
  return {
    version,
    tableCount: tables.items.length,
    tablesTruncated: tables.truncated,
    elapsedMs: elapsedSince(start),
  };
}

function mysqlDatabaseDriverAdapterOf(
  driver: "mysql" | "mariadb",
  dsnSchemes: readonly string[],
): DatabaseDriverAdapter {
  return {
    driver,
    dsnSchemes,
    quoteIdentifier,
    placeholder: () => "?",
    fingerprintMaterial: urlFingerprintMaterial,
    runQuery: runMysqlQuery,
    runExecute: runMysqlExecute,
    describeTables: describeMysqlTables,
    describeColumns: describeMysqlColumns,
    readRows: (target, table, offset, limit) =>
      readMysqlTableRows(target, table, offset, limit, driver),
    test: testMysqlEngine,
    close: closeMysqlPools,
  };
}

export const mysqlDatabaseDriverAdapter = mysqlDatabaseDriverAdapterOf("mysql", [
  "mysql",
  "mysql2",
]);

export const mariadbDatabaseDriverAdapter = mysqlDatabaseDriverAdapterOf("mariadb", [
  "mariadb",
]);
