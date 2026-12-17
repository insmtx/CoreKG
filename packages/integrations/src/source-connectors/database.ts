import { createHash } from "node:crypto";
import { isAbsolute, basename } from "node:path";
import { AppError } from "@corekg/framework";
import { closeMysqlPools, mysqlPoolOf } from "./database-mysql.js";
import {
  describeDatabaseColumns,
  describeDatabaseTables,
  databaseTargetFingerprint,
  readDatabaseTableRows,
  runDatabaseExecute,
  runDatabaseQuery,
  testDatabaseEngine,
} from "./database-engine.js";
import { closePgPools, pgPoolOf } from "./database-pg.js";
import { DEFAULT_READONLY_LIMITS, validateDatabaseQuery } from "./database-query.js";
import { resolveSqlitePath } from "./database-sqlite.js";
import type {
  DatabaseColumnInfo,
  DatabaseDriver,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTestResult,
} from "./database-types.js";
import { readSecret } from "./http.js";
import {
  MAX_TABLE_SYNC_BYTES,
  MAX_TABLE_SYNC_ROWS,
  renderTableDocument,
  type TableDocumentColumn,
} from "./database-table-document.js";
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

export interface DatabaseTableConfig {
  name: string;
  primaryKey: string;
  columns: string[];
  where: string | undefined;
}

export type DatabaseSyncMode = "rows" | "table";

export interface DatabaseConfig {
  dsnRef: string;
  driver: DatabaseDriver;
  schema: string;
  tables: DatabaseTableConfig[];
  batchSize: number;
  syncMode: DatabaseSyncMode;
}

export interface TableCursor {
  table: number;
  after: unknown;
}

export interface DatabaseSourceSpec {
  dsnRef: string;
  schema: string;
  tables: DatabaseTableConfig[];
  batchSize: number;
  syncMode: DatabaseSyncMode;
}

export interface DatabaseConfigShapeOptions {
  allowEmptyTables?: boolean;
}

/** Validates config shape only; never touches env or secrets. */
export function validateDatabaseConfigShape(
  config: unknown,
  opts: DatabaseConfigShapeOptions = {},
): DatabaseSourceSpec {
  const value = configObject(config);
  const dsnRef = requiredString(value, "dsn_ref");
  if (!/^SOURCE_[A-Z0-9_]+$/.test(dsnRef)) {
    throw INVALID_CONFIG("dsn_ref_must_start_with_SOURCE_");
  }
  const schema = identifierOf(requiredString(value, "schema"), "schema");
  const tables = tablesOf(value.tables, opts.allowEmptyTables === true);
  const batchSize = value.batch_size === undefined ? 200 : batchSizeOf(value.batch_size);
  const syncMode = syncModeOf(value);
  return { dsnRef, schema, tables, batchSize, syncMode };
}

export function databaseConfigOf(
  config: unknown,
  opts: DatabaseConfigShapeOptions = {},
): DatabaseConfig {
  const spec = validateDatabaseConfigShape(config, opts);
  const dsn = readSecret(spec.dsnRef);
  return { ...spec, driver: driverOf(dsn) };
}

function driverOf(dsn: string): DatabaseDriver {
  if (isAbsolute(dsn) || dsn.startsWith("sqlite:")) {
    return "sqlite";
  }
  let scheme: string;
  try {
    scheme = new URL(dsn).protocol.slice(0, -1).toLowerCase();
  } catch {
    throw INVALID_CONFIG("dsn_ref_must_hold_a_valid_url");
  }
  if (scheme === "postgres" || scheme === "postgresql") {
    return "postgres";
  }
  if (scheme === "mysql" || scheme === "mysql2") {
    return "mysql";
  }
  if (scheme === "mariadb") {
    return "mariadb";
  }
  throw INVALID_CONFIG("dsn_must_be_postgres_mysql_mariadb_or_sqlite");
}

function identifierOf(value: string, label: string): string {
  if (!IDENTIFIER.test(value)) {
    throw INVALID_CONFIG(`${label}_must_be_an_identifier`);
  }
  return value;
}

function tablesOf(value: unknown, allowEmpty: boolean): DatabaseTableConfig[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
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

function syncModeOf(value: Record<string, unknown>): DatabaseSyncMode {
  const raw = value.sync_mode ?? value.mode ?? (value.table_sync === true ? "table" : undefined);
  if (raw === undefined) {
    return "rows";
  }
  if (raw !== "rows" && raw !== "table") {
    throw INVALID_CONFIG("sync_mode_must_be_rows_or_table");
  }
  return raw;
}

function batchSizeOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_BATCH) {
    throw INVALID_CONFIG("batch_size_must_be_1_to_1000");
  }
  return value;
}

export type ReadonlyQueryResult = DatabaseQueryResult;

export interface DatabaseConnector extends SourceConnector {
  listTables(config: unknown): Array<{ name: string; primaryKey: string; columns: string[] }>;
  readRows(
    config: unknown,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: (string | null)[][] }>;
  testConnection(config: unknown): Promise<DatabaseTestResult>;
  targetFingerprint(config: unknown): Promise<string>;
  suggestName(config: unknown): Promise<string>;
  listSchemaTables(
    config: unknown,
    opts?: { search?: string; offset?: number },
  ): Promise<DatabaseSchemaPage>;
  describeTable(config: unknown, table: string): Promise<DatabaseColumnInfo[]>;
  queryReadonly(config: unknown, sql: string, params?: unknown[]): Promise<ReadonlyQueryResult>;
  validateReadonlyQuery?(sql: string): void;
  execute(config: unknown, sql: string, params?: unknown[]): Promise<DatabaseQueryResult>;
}

function engineTargetOf(parsed: DatabaseConfig): DatabaseEngineTarget {
  return {
    driver: parsed.driver,
    dsn: readSecret(parsed.dsnRef),
    schema: parsed.schema,
    allowedTables: parsed.tables.map((table) => table.name),
  };
}

function interactionTargetOf(config: unknown): {
  parsed: DatabaseConfig;
  target: DatabaseEngineTarget;
} {
  const parsed = databaseConfigOf(config, { allowEmptyTables: true });
  return { parsed, target: engineTargetOf(parsed) };
}

export function createDatabaseConnector(): DatabaseConnector {
  return {
    type: "database",
    validateConfig(config: unknown): void {
      databaseConfigOf(config);
    },
    async list(input) {
      const config = databaseConfigOf(input.config);
      if (config.syncMode === "table") {
        return listTableDocuments(config, input.cursor, input.limit);
      }
      const cursor = cursorOf(input.cursor, config.tables.length);
      const table = config.tables[cursor.table];
      if (table === undefined) {
        return { items: [], nextCursor: null, exhausted: true };
      }
      const page = await selectRows(config, table, cursor.after, config.batchSize);
      const rows = page.rows;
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
      const finishedTable =
        (!page.truncated && rows.length < config.batchSize) || lastKey === null;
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
        ...(item.revision === undefined ? {} : { revision: item.revision }),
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
      const { target } = interactionTargetOf(config);
      return readDatabaseTableRows(target, tableName, offset, limit);
    },
    async testConnection(config: unknown): Promise<DatabaseTestResult> {
      const { target } = interactionTargetOf(config);
      return testDatabaseEngine(target);
    },
    async targetFingerprint(config: unknown): Promise<string> {
      const { target } = interactionTargetOf(config);
      return databaseTargetFingerprint(target);
    },
    async suggestName(config: unknown): Promise<string> {
      const { parsed, target } = interactionTargetOf(config);
      if (parsed.driver === "sqlite") {
        return basename(resolveSqlitePath(target.dsn));
      }
      try {
        const url = new URL(target.dsn);
        const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
        return database !== "" ? database : url.hostname;
      } catch {
        return parsed.schema;
      }
    },
    async listSchemaTables(config: unknown, opts: { search?: string; offset?: number } = {}) {
      const { target } = interactionTargetOf(config);
      return describeDatabaseTables(target, opts);
    },
    async describeTable(config: unknown, table: string) {
      const { target } = interactionTargetOf(config);
      return describeDatabaseColumns(target, table);
    },
    async queryReadonly(
      config: unknown,
      sql: string,
      params: unknown[] = [],
    ): Promise<ReadonlyQueryResult> {
      const { target } = interactionTargetOf(config);
      return runDatabaseQuery(target, { sql, params });
    },
    async execute(config: unknown, sql: string, params: unknown[] = []) {
      const { target } = interactionTargetOf(config);
      return runDatabaseExecute(target, { sql, params });
    },
    validateReadonlyQuery(sql: string): void {
      validateDatabaseQuery(sql, null);
    },
  };
}

/** Keeps whole rows only, cutting off when the row or byte budget would be exceeded. */
export function truncateRows(
  columns: string[],
  rows: readonly (readonly unknown[])[],
  limits: { maxRows: number; maxBytes: number } = DEFAULT_READONLY_LIMITS,
): { columns: string[]; rows: string[][]; truncated: boolean } {
  const kept: string[][] = [];
  let keptBytes = 0;
  for (const row of rows) {
    if (kept.length >= limits.maxRows) {
      return { columns, rows: kept, truncated: true };
    }
    const cells = row.map(cellText);
    const size = Buffer.byteLength(JSON.stringify(cells));
    if (keptBytes + size > limits.maxBytes) {
      return { columns, rows: kept, truncated: true };
    }
    keptBytes += size;
    kept.push(cells);
  }
  return { columns, rows: kept, truncated: false };
}

export const databaseSourceConnector: DatabaseConnector = createDatabaseConnector();

interface TableDocumentCursor {
  table_index: number;
}

function tableCursorOf(cursor: unknown): TableDocumentCursor {
  if (typeof cursor === "object" && cursor !== null) {
    const index = (cursor as { table_index?: unknown }).table_index;
    if (typeof index === "number" && Number.isInteger(index) && index >= 0) {
      return { table_index: index };
    }
  }
  return { table_index: 0 };
}

/** One page per table: schema metadata plus bounded keyset-fetched rows. */
async function listTableDocuments(
  config: DatabaseConfig,
  cursor: unknown,
  limit: number,
): Promise<{
  items: SourceItem[];
  nextCursor: unknown;
  exhausted: boolean;
}> {
  const start = tableCursorOf(cursor).table_index;
  const maxItems = Math.max(1, Math.trunc(limit));
  const target = engineTargetOf(config);
  const items: SourceItem[] = [];
  let index = start;
  while (index < config.tables.length && items.length < maxItems) {
    const table = config.tables[index]!;
    index += 1;
    let metadata: DatabaseColumnInfo[];
    try {
      metadata = await describeDatabaseColumns(target, table.name);
    } catch (error) {
      // A dropped or renamed table disappears from the next sync; full-sync
      // cleanup then soft-deletes its document.
      if (error instanceof AppError && error.code === "table_not_allowed") {
        continue;
      }
      throw error;
    }
    const rows = await fetchTableRows(config, table);
    const columns: TableDocumentColumn[] = table.columns.map((name) => {
      const info = metadata.find((column) => column.name === name);
      return {
        name,
        dataType: info?.dataType ?? "",
        nullable: info?.nullable ?? true,
        primaryKey: name === table.primaryKey || info?.primaryKey === true,
      };
    });
    const content = renderTableDocument({
      table: table.name,
      columns,
      rows: rows.rows,
      truncated: rows.truncated,
    });
    items.push({
      externalId: `table:${table.name}`,
      title: table.name,
      mimeType: "text/markdown",
      revision: createHash("sha256").update(content).digest("hex"),
      content,
    });
  }
  const nextCursor =
    index >= config.tables.length ? null : ({ table_index: index } satisfies TableDocumentCursor);
  return { items, nextCursor, exhausted: nextCursor === null };
}

async function fetchTableRows(
  config: DatabaseConfig,
  table: DatabaseTableConfig,
): Promise<{ rows: string[][]; truncated: boolean }> {
  const rows: string[][] = [];
  let bytes = 0;
  let after: unknown = null;
  while (true) {
    const batch = await selectRows(config, table, after, config.batchSize);
    for (const raw of batch.rows) {
      if (rows.length >= MAX_TABLE_SYNC_ROWS) {
        return { rows, truncated: true };
      }
      const cells = table.columns.map((_, columnIndex) => cellText(raw[columnIndex]));
      const size = Buffer.byteLength(JSON.stringify(cells));
      if (bytes + size > MAX_TABLE_SYNC_BYTES) {
        return { rows, truncated: true };
      }
      bytes += size;
      rows.push(cells);
    }
    if (!batch.truncated && batch.rows.length < config.batchSize) {
      return { rows, truncated: false };
    }
    const last =
      batch.rows.length === 0 ? null : lastKeyOf(table, batch.rows.at(-1)!);
    if (last === null || last === undefined || last === after) {
      return { rows, truncated: true };
    }
    after = last;
  }
}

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
): Promise<{ rows: unknown[][]; truncated: boolean }> {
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

  if (config.driver === "sqlite") {
    const result = await runDatabaseQuery(
      {
        driver: "sqlite",
        dsn,
        schema: config.schema,
        allowedTables: config.tables.map((entry) => entry.name),
      },
      { sql: text, params: values },
    );
    return { rows: result.rows, truncated: result.truncated };
  }

  if (config.driver === "postgres") {
    const client = await pgPoolOf(dsn).connect();
    try {
      await client.query("begin read only");
      await client.query("set local statement_timeout = 30000");
      const result = await client.query({ text, values, rowMode: "array" });
      await client.query("commit");
      return { rows: result.rows as unknown[][], truncated: false };
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  const connection = await mysqlPoolOf(dsn).getConnection();
  let broken = false;
  try {
    await setMysqlSessionTimeout(connection, config.driver, true);
    await connection.query("start transaction read only");
    const [rows] = await connection.query({ sql: text, values, rowsAsArray: true });
    await connection.commit();
    return { rows: rows as unknown[][], truncated: false };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    if (!broken) {
      try {
        await setMysqlSessionTimeout(connection, config.driver, false);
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

async function setMysqlSessionTimeout(
  connection: Awaited<ReturnType<ReturnType<typeof mysqlPoolOf>["getConnection"]>>,
  driver: DatabaseDriver,
  enabled: boolean,
): Promise<void> {
  if (driver === "mariadb") {
    await connection.query(
      enabled ? "set session max_statement_time = 30" : "set session max_statement_time = 0",
    );
  } else {
    await connection.query(
      enabled ? "set session max_execution_time = 30000" : "set session max_execution_time = 0",
    );
  }
}

function quoteOf(driver: DatabaseDriver, identifier: string): string {
  return driver === "postgres" || driver === "sqlite"
    ? `"${identifier.replace(/"/g, '""')}"`
    : `\`${identifier.replace(/`/g, "``")}\``;
}

function placeholderOf(driver: DatabaseDriver, position: number): string {
  return driver === "postgres" ? `$${position}` : "?";
}

/** Tests and graceful shutdown close every cached pool. */
export async function closeDatabaseConnectionPools(): Promise<void> {
  await Promise.allSettled([closePgPools(), closeMysqlPools()]);
}
