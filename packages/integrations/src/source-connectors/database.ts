import { Pool as PgPool } from "pg";
import mysql from "mysql2/promise";
import { AppError } from "@corekg/framework";
import { DEFAULT_READONLY_LIMITS, validateDatabaseQuery } from "./database-query.js";
import { readSecret } from "./http.js";
import {
  INVALID_CONFIG,
  configObject,
  requiredString,
  type SourceConnector,
  type SourceItem,
} from "./types.js";

export { DEFAULT_READONLY_LIMITS };

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_BATCH = 1000;
const BROWSE_LIMIT = 200;

export interface DatabaseTableConfig {
  name: string;
  primaryKey: string;
  columns: string[];
  where: string | undefined;
}

export interface DatabaseConfig {
  dsnRef: string;
  driver: "postgres" | "mysql";
  schema: string;
  tables: DatabaseTableConfig[];
  batchSize: number;
}

export interface TableCursor {
  table: number;
  after: unknown;
}

const pgPools = new Map<string, PgPool>();
const mysqlPools = new Map<string, mysql.Pool>();

export interface DatabaseSourceSpec {
  dsnRef: string;
  schema: string;
  tables: DatabaseTableConfig[];
  batchSize: number;
}

/** Validates config shape only; never touches env or secrets. */
export function validateDatabaseConfigShape(config: unknown): DatabaseSourceSpec {
  const value = configObject(config);
  const dsnRef = requiredString(value, "dsn_ref");
  if (!/^SOURCE_[A-Z0-9_]+$/.test(dsnRef)) {
    throw INVALID_CONFIG("dsn_ref_must_start_with_SOURCE_");
  }
  const schema = identifierOf(requiredString(value, "schema"), "schema");
  const tables = tablesOf(value.tables);
  const batchSize = value.batch_size === undefined ? 200 : batchSizeOf(value.batch_size);
  return { dsnRef, schema, tables, batchSize };
}

export function databaseConfigOf(config: unknown): DatabaseConfig {
  const spec = validateDatabaseConfigShape(config);
  const dsn = readSecret(spec.dsnRef);
  return { ...spec, driver: driverOf(dsn) };
}

function driverOf(dsn: string): "postgres" | "mysql" {
  let scheme: string;
  try {
    scheme = new URL(dsn).protocol.slice(0, -1);
  } catch {
    throw INVALID_CONFIG("dsn_ref_must_hold_a_valid_url");
  }
  if (scheme === "postgres" || scheme === "postgresql") {
    return "postgres";
  }
  if (scheme === "mysql" || scheme === "mysql2") {
    return "mysql";
  }
  throw INVALID_CONFIG("dsn_must_be_postgres_or_mysql");
}

function identifierOf(value: string, label: string): string {
  if (!IDENTIFIER.test(value)) {
    throw INVALID_CONFIG(`${label}_must_be_an_identifier`);
  }
  return value;
}

function tablesOf(value: unknown): DatabaseTableConfig[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw INVALID_CONFIG("tables_required");
  }
  return value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw INVALID_CONFIG(`table_${index}_must_be_object`);
    }
    const table = entry as Record<string, unknown>;
    const name = identifierOf(requiredString(table, "name"), `table_${index}_name`);
    const primaryKey = identifierOf(
      requiredString(table, "primary_key"),
      `table_${index}_primary_key`,
    );
    if (!Array.isArray(table.columns) || table.columns.length === 0) {
      throw INVALID_CONFIG(`table_${index}_columns_required`);
    }
    const columns = table.columns.map((column, columnIndex) => {
      if (typeof column !== "string") {
        throw INVALID_CONFIG(`table_${index}_column_${columnIndex}_must_be_string`);
      }
      return identifierOf(column, `table_${index}_column_${columnIndex}`);
    });
    if (!columns.includes(primaryKey)) {
      throw INVALID_CONFIG(`table_${index}_primary_key_must_be_listed`);
    }
    const where = table.where;
    if (where !== undefined && (typeof where !== "string" || where.trim() === "")) {
      throw INVALID_CONFIG(`table_${index}_where_must_be_string`);
    }
    if (typeof where === "string") {
      rejectUnsafeFragment(where);
    }
    return { name, primaryKey, columns, where: where as string | undefined };
  });
}

/** Only one generated SELECT runs per call, so config can't smuggle a second. */
function rejectUnsafeFragment(fragment: string): void {
  if (
    fragment.includes(";") ||
    fragment.includes("--") ||
    fragment.includes("/*") ||
    fragment.includes("*/")
  ) {
    throw INVALID_CONFIG("where_must_be_a_single_condition");
  }
}

function batchSizeOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_BATCH) {
    throw INVALID_CONFIG("batch_size_must_be_1_to_1000");
  }
  return value;
}

export interface ReadonlyQueryResult {
  columns: string[];
  rows: string[][];
  truncated: boolean;
}

export interface DatabaseConnector extends SourceConnector {
  listTables(config: unknown): Array<{ name: string; primaryKey: string; columns: string[] }>;
  readRows(
    config: unknown,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: string[][] }>;
  testConnection(config: unknown): Promise<void>;
  queryReadonly(config: unknown, sql: string, params?: unknown[]): Promise<ReadonlyQueryResult>;
}

export function createDatabaseConnector(): DatabaseConnector {
  return {
    type: "database",
    validateConfig(config: unknown): void {
      databaseConfigOf(config);
    },
    async list(input) {
      const config = databaseConfigOf(input.config);
      const cursor = cursorOf(input.cursor, config.tables.length);
      const table = config.tables[cursor.table];
      if (table === undefined) {
        return { items: [], nextCursor: null, exhausted: true };
      }
      const rows = await selectRows(config, table, cursor.after, config.batchSize);
      const items: SourceItem[] = rows.map((values) => {
        const record: Record<string, string> = {};
        table.columns.forEach((column, index) => {
          record[column] = cellText(values[index]);
        });
        const key = cellText(values[table.columns.indexOf(table.primaryKey)]);
        return {
          externalId: `${table.name}:${key}`,
          title: `${table.name} ${key}`,
          content: JSON.stringify(record),
          revision: key,
          mimeType: "application/json",
        };
      });
      const lastKey = rows.at(-1) === undefined ? null : lastKeyOf(table, rows.at(-1)!);
      const finishedTable = rows.length < config.batchSize || lastKey === null;
      const nextTable = cursor.table + 1;
      const nextCursor: TableCursor | null = finishedTable
        ? nextTable >= config.tables.length
          ? null
          : { table: nextTable, after: null }
        : { table: cursor.table, after: lastKey };
      return { items, nextCursor, exhausted: nextCursor === null };
    },
    async fetch(item) {
      if (item.content === undefined) {
        throw INVALID_CONFIG("database_item_content_required");
      }
      return {
        bytes: Buffer.from(item.content, "utf8"),
        mime: item.mimeType ?? "application/json",
      };
    },
    listTables(config: unknown) {
      return databaseConfigOf(config).tables.map((table) => ({
        name: table.name,
        primaryKey: table.primaryKey,
        columns: table.columns,
      }));
    },
    async readRows(config: unknown, tableName: string, offset: number, limit: number) {
      const parsed = databaseConfigOf(config);
      if (!Number.isInteger(offset) || offset < 0) {
        throw new AppError("invalid_argument", 400, "invalid_offset");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > BROWSE_LIMIT) {
        throw new AppError("invalid_argument", 400, "limit_must_be_1_to_200");
      }
      const table = parsed.tables.find((entry) => entry.name === tableName);
      if (table === undefined) {
        throw new AppError("invalid_argument", 400, "table_not_allowed");
      }
      const rows = await selectRows(parsed, table, null, limit, offset);
      return {
        columns: table.columns,
        rows: rows.map((values) => values.map(cellText)),
      };
    },
    async testConnection(config: unknown): Promise<void> {
      const spec = validateDatabaseConfigShape(config);
      const dsn = readSecret(spec.dsnRef);
      const driver = driverOf(dsn);
      try {
        if (driver === "postgres") {
          await pgPoolOf(dsn).query("select 1");
        } else {
          await mysqlPoolOf(dsn).query("select 1");
        }
      } catch {
        // No driver error text: DSN and upstream details must not leak.
        throw new AppError("connection_failed", 400, "connection_failed");
      }
    },
    async queryReadonly(
      config: unknown,
      sql: string,
      params: unknown[] = [],
    ): Promise<ReadonlyQueryResult> {
      const parsed = databaseConfigOf(config);
      if (params.length > DEFAULT_READONLY_LIMITS.maxParams) {
        throw new AppError("invalid_argument", 400, "too_many_parameters");
      }
      validateDatabaseQuery(
        sql,
        parsed.tables.map((table) => table.name),
      );
      const dsn = readSecret(parsed.dsnRef);
      const timeout = String(DEFAULT_READONLY_LIMITS.timeoutMs);
      if (parsed.driver === "postgres") {
        const client = await pgPoolOf(dsn).connect();
        try {
          await client.query("begin read only");
          await client.query(`set local statement_timeout = ${timeout}`);
          const result = await client.query({ text: sql, values: params, rowMode: "array" });
          await client.query("commit");
          return truncateRows(
            (result.fields ?? []).map((field) => field.name),
            result.rows as unknown[][],
          );
        } catch (error) {
          await client.query("rollback").catch(() => undefined);
          throw readonlyError(error);
        } finally {
          client.release();
        }
      }
      const connection = await mysqlPoolOf(dsn).getConnection();
      try {
        await connection.query("set session transaction read only");
        await connection.query(`set session max_execution_time = ${timeout}`);
        await connection.query("start transaction read only");
        const [rows, fields] = (await connection.query({
          sql,
          values: params,
          rowsAsArray: true,
        })) as [unknown[][], { name: string }[]];
        await connection.commit();
        return truncateRows(
          fields.map((field) => field.name),
          rows,
        );
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw readonlyError(error);
      } finally {
        connection.release();
      }
    },
  };
}

/** Keeps whole rows only, cutting off when the row or byte budget would be exceeded. */
export function truncateRows(
  columns: string[],
  rows: readonly (readonly unknown[])[],
  limits: { maxRows: number; maxBytes: number } = DEFAULT_READONLY_LIMITS,
): ReadonlyQueryResult {
  const kept: string[][] = [];
  let bytes = 0;
  for (const row of rows) {
    if (kept.length >= limits.maxRows) {
      return { columns, rows: kept, truncated: true };
    }
    const cells = row.map(cellText);
    const size = Buffer.byteLength(JSON.stringify(cells));
    if (bytes + size > limits.maxBytes) {
      return { columns, rows: kept, truncated: true };
    }
    bytes += size;
    kept.push(cells);
  }
  return { columns, rows: kept, truncated: false };
}

/** Maps driver errors to codes; never carries SQL, results, DSN or driver text. */
function readonlyError(error: unknown): AppError {
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  const message = error instanceof Error ? error.message : "";
  if (code === "57014" || code === "ER_QUERY_TIMEOUT" || /timeout/i.test(message)) {
    return new AppError("query_timeout", 408, "query_timeout");
  }
  return new AppError("query_failed", 400, "query_failed");
}

export const databaseSourceConnector: DatabaseConnector = createDatabaseConnector();

function cursorOf(cursor: unknown, tableCount: number): TableCursor {
  if (typeof cursor === "object" && cursor !== null) {
    const value = cursor as { table?: unknown; after?: unknown };
    if (
      typeof value.table === "number" &&
      Number.isInteger(value.table) &&
      value.table >= 0 &&
      value.table <= tableCount
    ) {
      return { table: value.table, after: value.after ?? null };
    }
    const legacy = (cursor as { value?: unknown }).value;
    if (legacy !== undefined) {
      return { table: 0, after: legacy };
    }
  }
  return { table: 0, after: null };
}

function lastKeyOf(table: DatabaseTableConfig, values: unknown[]): unknown {
  return values[table.columns.indexOf(table.primaryKey)] ?? null;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value)) {
    return value.toString("base64");
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

async function selectRows(
  config: DatabaseConfig,
  table: DatabaseTableConfig,
  after: unknown,
  limit: number,
  offset?: number,
): Promise<unknown[][]> {
  const dsn = readSecret(config.dsnRef);
  const columns = table.columns.map((column) => quoteOf(config.driver, column)).join(", ");
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (table.where !== undefined) {
    conditions.push(`(${table.where})`);
  }
  if (after !== null && offset === undefined) {
    values.push(after);
    conditions.push(
      `${quoteOf(config.driver, table.primaryKey)} > ${placeholderOf(config.driver, values.length)}`,
    );
  }
  const where = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
  const page =
    offset === undefined ? ` limit ${limit}` : ` limit ${limit} offset ${offset}`;
  const text = `select ${columns} from ${quoteOf(config.driver, config.schema)}.${quoteOf(
    config.driver,
    table.name,
  )}${where} order by ${quoteOf(config.driver, table.primaryKey)} asc${page}`;

  if (config.driver === "postgres") {
    const pool = pgPoolOf(dsn);
    const client = await pool.connect();
    try {
      await client.query("begin read only");
      await client.query("set local statement_timeout = 30000");
      const result = await client.query({ text, values, rowMode: "array" });
      await client.query("commit");
      return result.rows as unknown[][];
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  const connection = await mysqlPoolOf(dsn).getConnection();
  try {
    await connection.query("set session transaction read only");
    await connection.query("set session max_execution_time = 30000");
    await connection.query("start transaction read only");
    const [rows] = await connection.query({ sql: text, values, rowsAsArray: true });
    await connection.commit();
    return rows as unknown[][];
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
}

function quoteOf(driver: "postgres" | "mysql", identifier: string): string {
  return driver === "postgres" ? `"${identifier}"` : `\`${identifier}\``;
}

function placeholderOf(driver: "postgres" | "mysql", position: number): string {
  return driver === "postgres" ? `$${position}` : "?";
}

function pgPoolOf(dsn: string): PgPool {
  const existing = pgPools.get(dsn);
  if (existing !== undefined) {
    return existing;
  }
  const pool = new PgPool({ connectionString: dsn, max: 2 });
  pgPools.set(dsn, pool);
  return pool;
}

function mysqlPoolOf(dsn: string): mysql.Pool {
  const existing = mysqlPools.get(dsn);
  if (existing !== undefined) {
    return existing;
  }
  const pool = mysql.createPool(dsn);
  mysqlPools.set(dsn, pool);
  return pool;
}

/** Tests and graceful shutdown close every cached pool. */
export async function closeDatabaseConnectionPools(): Promise<void> {
  const pg = [...pgPools.values()];
  const mysql2 = [...mysqlPools.values()];
  pgPools.clear();
  mysqlPools.clear();
  await Promise.allSettled([...pg.map((pool) => pool.end()), ...mysql2.map((pool) => pool.end())]);
}
