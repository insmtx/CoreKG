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
import { resolveSqlitePath, runSqliteQuery } from "./database-sqlite.js";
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
  primaryKey?: string;
  keyColumns?: string[];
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
    let primaryKey: string | undefined;
    if (table.primary_key !== undefined) {
      primaryKey = identifierOf(
        requiredString(table, "primary_key"),
        `table_${index}_primary_key`,
      );
    }
    if (!Array.isArray(table.columns) || table.columns.length === 0) {
      throw INVALID_CONFIG(`table_${index}_columns_required`);
    }
    const columns = table.columns.map((column, columnIndex) => {
      if (typeof column !== "string") {
        throw INVALID_CONFIG(`table_${index}_column_${columnIndex}_must_be_string`);
      }
      return identifierOf(column, `table_${index}_column_${columnIndex}`);
    });
    const keyColumns = keyColumnsOf(table, index);
    if (primaryKey !== undefined && !columns.includes(primaryKey)) {
      throw INVALID_CONFIG(`table_${index}_primary_key_must_be_listed`);
    }
    if (keyColumns !== undefined) {
      for (const column of keyColumns) {
        if (!columns.includes(column)) {
          throw INVALID_CONFIG(`table_${index}_key_columns_must_be_listed`);
        }
      }
    }
    const where = table.where;
    if (where !== undefined && (typeof where !== "string" || where.trim() === "")) {
      throw INVALID_CONFIG(`table_${index}_where_must_be_string`);
    }
    if (typeof where === "string") {
      rejectUnsafeFragment(where);
    }
    return {
      name,
      ...(primaryKey === undefined ? {} : { primaryKey }),
      ...(keyColumns === undefined ? {} : { keyColumns }),
      columns,
      where: where as string | undefined,
    };
  });
}

function keyColumnsOf(
  table: Record<string, unknown>,
  index: number,
): string[] | undefined {
  const raw = table.key_columns;
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw INVALID_CONFIG(`table_${index}_key_columns_required`);
  }
  return raw.map((column, columnIndex) => {
    if (typeof column !== "string") {
      throw INVALID_CONFIG(`table_${index}_key_column_${columnIndex}_must_be_string`);
    }
    return identifierOf(column, `table_${index}_key_column_${columnIndex}`);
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
  listTables(
    config: unknown,
  ): Array<{ name: string; primaryKey?: string; keyColumns?: string[]; columns: string[] }>;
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
      const target = engineTargetOf(config);
      const resolution = resolveTableKey(
        table,
        await describeDatabaseColumns(target, table.name),
      );
      const page =
        resolution.keyset && resolution.keyColumns !== null
          ? await selectRows(config, table, {
              mode: "keyset",
              keyColumns: resolution.keyColumns,
              after: cursor.after,
              limit: config.batchSize,
            })
          : await selectRows(config, table, {
              mode: "all",
              orderColumns: table.columns,
            });
      const rows = page.rows;
      const items: SourceItem[] = [];
      const seenIds = new Set<string>();
      for (const values of rows) {
        const item = rowItem(table, resolution, values);
        if (!seenIds.has(item.externalId)) {
          seenIds.add(item.externalId);
          items.push(item);
        }
      }
      const lastKey =
        resolution.keyset && resolution.keyColumns !== null && rows.at(-1) !== undefined
          ? lastKeyOf(resolution.keyColumns, table.columns, rows.at(-1)!)
          : null;
      const finishedTable =
        !resolution.keyset ||
        (!page.truncated && rows.length < config.batchSize) ||
        lastKey === null;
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
        ...(table.primaryKey === undefined ? {} : { primaryKey: table.primaryKey }),
        ...(table.keyColumns === undefined ? {} : { keyColumns: table.keyColumns }),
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
    const resolution = resolveTableKey(table, metadata);
    const rows = await fetchTableRows(config, table, resolution);
    const columns: TableDocumentColumn[] = table.columns.map((name) => {
      const info = metadata.find((column) => column.name === name);
      return {
        name,
        dataType: info?.dataType ?? "",
        nullable: info?.nullable ?? true,
        primaryKey:
          name === table.primaryKey ||
          table.keyColumns?.includes(name) === true ||
          info?.primaryKey === true,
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

interface TableKeyResolution {
  keyColumns: string[] | null;
  keyset: boolean;
}

function resolveTableKey(
  table: DatabaseTableConfig,
  metadata: readonly DatabaseColumnInfo[],
): TableKeyResolution {
  const actualPk = metadata.filter((column) => column.primaryKey).map((column) => column.name);
  const configured =
    table.keyColumns ??
    (table.primaryKey === undefined ? undefined : [table.primaryKey]);
  if (configured !== undefined && configured.length > 0) {
    for (const column of configured) {
      if (!metadata.some((entry) => entry.name === column)) {
        throw INVALID_CONFIG(`key_column_not_found:${table.name}.${column}`);
      }
    }
    const keyset =
      actualPk.length > 0 &&
      sameColumnSet(configured, actualPk) &&
      actualPk.every((column) => table.columns.includes(column));
    return { keyColumns: configured, keyset };
  }
  if (actualPk.length > 0 && actualPk.every((column) => table.columns.includes(column))) {
    return { keyColumns: actualPk, keyset: true };
  }
  return { keyColumns: null, keyset: false };
}

function sameColumnSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((column) => right.includes(column));
}

async function fetchTableRows(
  config: DatabaseConfig,
  table: DatabaseTableConfig,
  resolution: TableKeyResolution,
): Promise<{ rows: string[][]; truncated: boolean }> {
  const rows: string[][] = [];
  let bytes = 0;
  const append = (raw: readonly unknown[]): boolean => {
    if (rows.length >= MAX_TABLE_SYNC_ROWS) {
      return false;
    }
    const cells = table.columns.map((_, columnIndex) => cellText(raw[columnIndex]));
    const size = Buffer.byteLength(JSON.stringify(cells));
    if (bytes + size > MAX_TABLE_SYNC_BYTES) {
      return false;
    }
    bytes += size;
    rows.push(cells);
    return true;
  };
  if (!resolution.keyset || resolution.keyColumns === null) {
    // Keyless sources have no safe keyset; fetch one deterministic page and let
    // the row/byte budget mark truncation.
    const batch = await selectRows(config, table, {
      mode: "all",
      orderColumns: table.columns,
      limit: MAX_TABLE_SYNC_ROWS + 1,
    });
    for (const raw of batch.rows) {
      if (!append(raw)) {
        return { rows, truncated: true };
      }
    }
    return { rows, truncated: batch.truncated };
  }
  let after: unknown = null;
  while (true) {
    const batch = await selectRows(config, table, {
      mode: "keyset",
      keyColumns: resolution.keyColumns,
      after,
      limit: config.batchSize,
    });
    for (const raw of batch.rows) {
      if (!append(raw)) {
        return { rows, truncated: true };
      }
    }
    if (!batch.truncated && batch.rows.length < config.batchSize) {
      return { rows, truncated: false };
    }
    const last =
      batch.rows.length === 0
        ? null
        : lastKeyOf(resolution.keyColumns, table.columns, batch.rows.at(-1)!);
    if (last === null || last === undefined || keyEquals(last, after)) {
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

function lastKeyOf(
  keyColumns: readonly string[],
  columns: readonly string[],
  values: readonly unknown[],
): unknown {
  const key = keyColumns.map((column) => values[columns.indexOf(column)]);
  if (key.length === 1) {
    return key[0] ?? null;
  }
  return key;
}

function keyEquals(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  }
  return Object.is(left, right);
}

interface RowItemKeyResolution {
  keyColumns: string[] | null;
}

function rowItem(
  table: DatabaseTableConfig,
  resolution: RowItemKeyResolution,
  values: readonly unknown[],
): SourceItem {
  const record: Record<string, string> = {};
  table.columns.forEach((column, index) => {
    record[column] = cellText(values[index]);
  });
  const rowHash = hashRow(table.columns, values);
  const identity =
    resolution.keyColumns === null
      ? rowHash
      : resolution.keyColumns
          .map((column) => cellText(values[table.columns.indexOf(column)]))
          .join(":");
  return {
    externalId: `${table.name}:${identity}`,
    title: `${table.name} ${identity}`,
    content: JSON.stringify(record),
    revision: rowHash,
    mimeType: "application/json",
  };
}

function hashRow(columns: readonly string[], values: readonly unknown[]): string {
  const canonical = columns.map((column, index) => [column, canonicalCell(values[index])]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function canonicalCell(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value)) {
    return value.toString("base64");
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString("base64");
  }
  if (Array.isArray(value)) {
    return value.map(canonicalCell);
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .map((key) => [key, canonicalCell(record[key])]);
  }
  return cellText(value);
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

type RowQuery =
  | { mode: "keyset"; keyColumns: string[]; after: unknown; limit: number }
  | { mode: "all"; orderColumns: string[]; limit?: number };

async function selectRows(
  config: DatabaseConfig,
  table: DatabaseTableConfig,
  query: RowQuery,
): Promise<{ rows: unknown[][]; truncated: boolean }> {
  const dsn = readSecret(config.dsnRef);
  const columns = table.columns.map((column) => quoteOf(config.driver, column)).join(", ");
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (table.where !== undefined) {
    conditions.push(`(${table.where})`);
  }
  if (query.mode === "keyset" && query.after !== null && query.after !== undefined) {
    if (query.keyColumns.length === 1) {
      values.push(query.after);
      conditions.push(
        `${quoteOf(config.driver, query.keyColumns[0]!)} > ${placeholderOf(config.driver, values.length)}`,
      );
    } else {
      const afterValues = Array.isArray(query.after)
        ? query.after
        : query.keyColumns.map(() => query.after);
      const placeholders = query.keyColumns.map((_, index) => {
        values.push(afterValues[index]);
        return placeholderOf(config.driver, values.length);
      });
      conditions.push(
        `(${query.keyColumns.map((column) => quoteOf(config.driver, column)).join(", ")}) > (${placeholders.join(", ")})`,
      );
    }
  }
  const where = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
  const orderColumns =
    query.mode === "keyset" ? query.keyColumns : query.orderColumns;
  const orderBy = orderColumns.map((column) => quoteOf(config.driver, column)).join(", ");
  const page =
    query.mode === "keyset"
      ? ` limit ${query.limit}`
      : query.limit === undefined
        ? ""
        : ` limit ${query.limit}`;
  const text = `select ${columns} from ${quoteOf(config.driver, config.schema)}.${quoteOf(
    config.driver,
    table.name,
  )}${where} order by ${orderBy} asc${page}`;

  if (config.driver === "sqlite") {
    const target: DatabaseEngineTarget = {
      driver: "sqlite",
      dsn,
      schema: config.schema,
      allowedTables: config.tables.map((entry) => entry.name),
    };
    const result =
      query.mode === "all"
        ? await runSqliteQuery(
            target,
            { sql: text, params: values },
            {
              maxRows: query.limit ?? Number.MAX_SAFE_INTEGER,
              maxBytes: Number.MAX_SAFE_INTEGER,
            },
          )
        : await runDatabaseQuery(target, { sql: text, params: values });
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
