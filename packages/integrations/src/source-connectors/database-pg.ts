import { Pool as PgPool, type PoolClient } from "pg";
import { AppError } from "@corekg/framework";
import type { DatabaseDriverAdapter } from "./database-driver.js";
import { urlFingerprintMaterial } from "./database-driver.js";
import { DEFAULT_READONLY_LIMITS } from "./database-query.js";
import type {
  DatabaseColumnInfo,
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

const pgPools = new Map<string, PgPool>();

export function pgPoolOf(dsn: string): PgPool {
  const existing = pgPools.get(dsn);
  if (existing !== undefined) {
    return existing;
  }
  const pool = new PgPool({ connectionString: dsn, max: 4 });
  pgPools.set(dsn, pool);
  return pool;
}

export async function closePgPools(): Promise<void> {
  const pools = [...pgPools.values()];
  pgPools.clear();
  await Promise.allSettled(pools.map((pool) => pool.end()));
}

function mapPgError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  const message = error instanceof Error ? error.message : "";
  if (code === "57014" || /timeout/i.test(message)) {
    return new AppError("query_timeout", 408, "query_timeout");
  }
  if (code === "25006" || /read-only transaction/i.test(message)) {
    return new AppError("read_only_statement", 400, "read_only_statement");
  }
  if (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "28P01" ||
    code === "28000" ||
    code === "3D000"
  ) {
    return new AppError("connection_failed", 400, "connection_failed");
  }
  return new AppError("query_failed", 400, "query_failed");
}

function elapsedSince(start: number): number {
  return Math.max(0, Math.round(performance.now() - start));
}

async function rollbackQuietly(client: PoolClient): Promise<boolean> {
  try {
    await client.query("rollback");
    return true;
  } catch {
    return false;
  }
}

async function withPgConnection<T>(
  target: DatabaseEngineTarget,
  readOnly: boolean,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const pool = pgPoolOf(target.dsn);
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (error) {
    throw mapPgError(error);
  }
  let broken = false;
  try {
    await client.query(readOnly ? "begin read only" : "begin");
    await client.query(`set local statement_timeout = ${DEFAULT_READONLY_LIMITS.timeoutMs}`);
    await client.query("set local lock_timeout = 10000");
    await client.query("set local idle_in_transaction_session_timeout = 30000");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    broken = !(await rollbackQuietly(client));
    throw mapPgError(error);
  } finally {
    client.release(broken);
  }
}

export async function runPgQuery(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
  limits?: { maxRows: number; maxBytes: number },
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const params = validateDatabaseParams(input.params);
  return withPgConnection(target, true, async (client) => {
    let result;
    try {
      result = await client.query({
        text: input.sql,
        values: params,
        rowMode: "array",
      });
    } catch (error) {
      throw mapPgError(error);
    }
    const columns = (result.fields ?? []).map((field) => field.name);
    if (columns.length === 0) {
      throw new AppError("read_only_statement", 400, "read_only_statement");
    }
    const formatted = formatDatabaseRows(result.rows as unknown[][], target.driver, limits);
    return {
      columns,
      rows: formatted.rows,
      truncated: formatted.truncated,
      rowCount: formatted.rows.length,
      elapsedMs: elapsedSince(start),
    };
  });
}

export async function runPgExecute(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const params = validateDatabaseParams(input.params);
  return withPgConnection(target, false, async (client) => {
    let result;
    try {
      result = await client.query({
        text: input.sql,
        values: params,
        rowMode: "array",
      });
    } catch (error) {
      throw mapPgError(error);
    }
    const columns = (result.fields ?? []).map((field) => field.name);
    const formatted = formatDatabaseRows((result.rows ?? []) as unknown[][], target.driver);
    return {
      columns,
      rows: formatted.rows,
      truncated: formatted.truncated,
      rowCount: formatted.rows.length,
      elapsedMs: elapsedSince(start),
      affected: typeof result.rowCount === "number" ? result.rowCount : 0,
    };
  });
}

function schemaOf(target: DatabaseEngineTarget): string {
  return target.schema === "" ? "public" : target.schema;
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export async function describePgTables(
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
  return withPgConnection(target, true, async (client) => {
    const conditions = ["table_schema = $1", "table_type IN ('BASE TABLE', 'VIEW')"];
    const values: unknown[] = [schemaOf(target)];
    if (opts.search !== undefined && opts.search !== "") {
      values.push(opts.search);
      conditions.push(`lower(table_name) LIKE '%' || lower($${values.length}) || '%'`);
    }
    if (target.allowedTables.length > 0) {
      values.push([...target.allowedTables]);
      conditions.push(`table_name = ANY($${values.length}::text[])`);
    }
    values.push(DEFAULT_READONLY_LIMITS.maxRows + 1, offset);
    const limitPos = values.length - 1;
    const offsetPos = values.length;
    const result = await client.query({
      text: `select table_name from information_schema.tables
        where ${conditions.join(" and ")}
        order by table_name limit $${limitPos} offset $${offsetPos}`,
      values,
    });
    const rows = result.rows as Array<{ table_name: string }>;
    const truncated = rows.length > DEFAULT_READONLY_LIMITS.maxRows;
    return {
      items: rows
        .slice(0, DEFAULT_READONLY_LIMITS.maxRows)
        .map((row) => ({ name: row.table_name })),
      truncated,
      offset,
    };
  });
}

export async function describePgColumns(
  target: DatabaseEngineTarget,
  table: string,
): Promise<DatabaseColumnInfo[]> {
  if (target.allowedTables.length > 0 && !target.allowedTables.includes(table)) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  return withPgConnection(target, true, async (client) => {
    const result = await client.query({
      text: `select c.column_name, c.data_type, c.is_nullable,
        exists (
          select 1 from information_schema.table_constraints tc
          join information_schema.key_column_usage kcu
            on tc.constraint_name = kcu.constraint_name
            and tc.table_schema = kcu.table_schema
            and tc.table_name = kcu.table_name
          where tc.constraint_type = 'PRIMARY KEY'
            and tc.table_schema = c.table_schema
            and tc.table_name = c.table_name
            and kcu.column_name = c.column_name
        ) as is_pk
        from information_schema.columns c
        where c.table_schema = $1 and c.table_name = $2
        order by c.ordinal_position`,
      values: [schemaOf(target), table],
    });
    if (result.rows.length === 0) {
      throw new AppError("table_not_allowed", 400, "table_not_allowed");
    }
    return (result.rows as Array<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      is_pk: boolean;
    }>).map((row) => ({
      name: row.column_name,
      dataType: row.data_type,
      nullable: row.is_nullable === "YES",
      primaryKey: row.is_pk === true,
    }));
  });
}

export async function readPgTableRows(
  target: DatabaseEngineTarget,
  table: string,
  offset: number,
  limit: number,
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
  return withPgConnection(target, true, async (client) => {
    const exists = await client.query({
      text: `select 1 from information_schema.tables
        where table_schema = $1 and table_name = $2 and table_type in ('BASE TABLE', 'VIEW')`,
      values: [schemaOf(target), table],
    });
    if (exists.rows.length === 0) {
      throw new AppError("table_not_allowed", 400, "table_not_allowed");
    }
    const result = await client.query({
      text: `select * from ${quoteIdentifier(schemaOf(target))}.${quoteIdentifier(table)} limit $1 offset $2`,
      values: [limit, offset],
      rowMode: "array",
    });
    const columns = (result.fields ?? []).map((field) => field.name);
    return {
      columns,
      rows: (result.rows as unknown[][]).map((values) =>
        values.map((value) => formatDatabaseCell(value, target.driver)),
      ),
    };
  });

}

export async function testPgEngine(target: DatabaseEngineTarget): Promise<DatabaseTestResult> {
  const start = performance.now();
  const version = await withPgConnection(target, true, async (client) => {
    const result = await client.query({ text: "select version() as version", values: [] });
    return String((result.rows[0] as { version?: unknown } | undefined)?.version ?? "");
  });
  const tables = await describePgTables(target, {});
  return {
    version,
    tableCount: tables.items.length,
    tablesTruncated: tables.truncated,
    elapsedMs: elapsedSince(start),
  };
}

export const postgresDatabaseDriverAdapter: DatabaseDriverAdapter = {
  driver: "postgres",
  dsnSchemes: ["postgres", "postgresql"],
  quoteIdentifier,
  placeholder: (position) => `$${position}`,
  fingerprintMaterial: urlFingerprintMaterial,
  runQuery: runPgQuery,
  runExecute: runPgExecute,
  describeTables: describePgTables,
  describeColumns: describePgColumns,
  readRows: readPgTableRows,
  test: testPgEngine,
  close: closePgPools,
};
