import {
  ClickHouseError,
  createClient,
  type ClickHouseClient,
} from "@clickhouse/client";
import { AppError } from "@corekg/framework";
import type {
  DatabaseDriverAdapter,
  DatabaseQueryInput,
  DatabaseRowLimits,
  DatabaseRowPage,
} from "./database-driver.js";
import { urlFingerprintMaterial } from "./database-driver.js";
import { DEFAULT_READONLY_LIMITS } from "./database-query.js";
import type {
  DatabaseColumnInfo,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTestResult,
} from "./database-types.js";
import { formatDatabaseCell, validateDatabaseParams } from "./database-values.js";

const clickhouseClients = new Map<string, ClickHouseClient>();

const REQUEST_TIMEOUT_MS = DEFAULT_READONLY_LIMITS.timeoutMs + 5000;

export interface ClickHouseQueryBinding {
  sql: string;
  queryParams: Record<string, unknown>;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function elapsedSince(start: number): number {
  return Math.max(0, Math.round(performance.now() - start));
}

function mapClickHouseError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  const message = error instanceof Error ? error.message : "";
  const isServerError = error instanceof ClickHouseError;
  if (
    (isServerError && code === "159") ||
    /timeout|timed out/i.test(message) ||
    code === "ETIMEDOUT"
  ) {
    return new AppError("query_timeout", 408, "query_timeout");
  }
  if (
    (isServerError && code === "164") ||
    /read-only|readonly/i.test(message)
  ) {
    return new AppError("read_only_statement", 400, "read_only_statement");
  }
  if (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "ECONNRESET" ||
    code === "EAI_AGAIN" ||
    (isServerError && (code === "516" || code === "194" || code === "81")) ||
    /connection refused|connect ECONN|fetch failed/i.test(message)
  ) {
    return new AppError("connection_failed", 400, "connection_failed");
  }
  return new AppError("query_failed", 400, "query_failed");
}

function decodeDsnPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new AppError("invalid_argument", 400, "invalid_clickhouse_dsn");
  }
}

function parseClickHouseDsn(dsn: string): {
  secure: boolean;
  clientUrl: URL;
  username: string;
  password: string;
  database: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(dsn);
  } catch {
    throw new AppError("invalid_argument", 400, "invalid_clickhouse_dsn");
  }
  const scheme = parsed.protocol.slice(0, -1).toLowerCase();
  if (scheme !== "clickhouse" && scheme !== "clickhouses") {
    throw new AppError("invalid_argument", 400, "invalid_clickhouse_dsn");
  }
  if (parsed.hostname === "") {
    throw new AppError("invalid_argument", 400, "invalid_clickhouse_dsn");
  }
  const secure = scheme === "clickhouses";
  const clientUrl = new URL(`${secure ? "https" : "http"}://${parsed.host}`);
  if (parsed.port === "") {
    clientUrl.port = secure ? "8443" : "8123";
  }
  const search = new URLSearchParams(parsed.search);
  // Response compression is rejected by readonly=1 users; keep the client's default off.
  search.delete("compression_response");
  search.delete("compression_request");
  clientUrl.search = search.toString();
  return {
    secure,
    clientUrl,
    username: decodeDsnPart(parsed.username),
    password: decodeDsnPart(parsed.password),
    database: decodeDsnPart(parsed.pathname.replace(/^\/+/, "")),
  };
}

function clickhouseClientOf(dsn: string): ClickHouseClient {
  const existing = clickhouseClients.get(dsn);
  if (existing !== undefined) {
    return existing;
  }
  const parsed = parseClickHouseDsn(dsn);
  let client: ClickHouseClient;
  try {
    client = createClient({
      url: parsed.clientUrl,
      ...(parsed.username === "" ? {} : { username: parsed.username }),
      ...(parsed.password === "" ? {} : { password: parsed.password }),
      ...(parsed.database === "" ? {} : { database: parsed.database }),
      application: "corekg",
      request_timeout: REQUEST_TIMEOUT_MS,
      max_open_connections: 4,
      compression: { response: false, request: false },
      dangerously_log_query_text: false,
    });
  } catch (error) {
    throw mapClickHouseError(error);
  }
  clickhouseClients.set(dsn, client);
  return client;
}

export async function closeClickHouseClients(): Promise<void> {
  const clients = [...clickhouseClients.values()];
  clickhouseClients.clear();
  await Promise.allSettled(clients.map((client) => client.close()));
}

function clickHouseParamType(value: unknown): string {
  if (value === null) return "Nullable(String)";
  if (typeof value === "boolean") return "UInt8";
  if (typeof value === "string") return "String";
  if (typeof value === "number") {
    return Number.isInteger(value) ? "Int64" : "Float64";
  }
  throw new AppError("invalid_argument", 400, "invalid_argument");
}

/** Rewrites `?` placeholders (outside quotes) into ClickHouse `{pN:Type}` params. */
export function bindClickHouseQuery(
  sql: string,
  params: readonly unknown[],
): ClickHouseQueryBinding {
  const queryParams: Record<string, unknown> = {};
  const parts: string[] = [];
  let quote: "'" | '"' | "`" | null = null;
  let placeholder = 0;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!;
    if (quote !== null) {
      parts.push(char);
      if (char === "\\" && quote !== "`" && index + 1 < sql.length) {
        index += 1;
        parts.push(sql[index]!);
        continue;
      }
      if (char === quote) {
        if (sql[index + 1] === quote) {
          index += 1;
          parts.push(sql[index]!);
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      parts.push(char);
      continue;
    }
    if (char === "?") {
      placeholder += 1;
      if (placeholder > params.length) {
        throw new AppError("invalid_argument", 400, "parameter_count_mismatch");
      }
      const value = params[placeholder - 1];
      const key = `p${placeholder}`;
      queryParams[key] = value;
      parts.push(`{${key}:${clickHouseParamType(value)}}`);
      continue;
    }
    parts.push(char);
  }
  if (placeholder !== params.length) {
    throw new AppError("invalid_argument", 400, "parameter_count_mismatch");
  }
  return { sql: parts.join(""), queryParams };
}

function schemaOf(target: DatabaseEngineTarget): string {
  if (target.schema !== "") return target.schema;
  try {
    const database = decodeURIComponent(
      new URL(target.dsn).pathname.replace(/^\/+/, ""),
    );
    return database === "" ? "default" : database;
  } catch {
    return "default";
  }
}

async function readClickHouseRows(
  target: DatabaseEngineTarget,
  input: DatabaseQueryInput,
  limits: DatabaseRowLimits = DEFAULT_READONLY_LIMITS,
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const params = validateDatabaseParams(input.params);
  const bound = bindClickHouseQuery(input.sql, params);
  const client = clickhouseClientOf(target.dsn);
  let resultSet;
  try {
    resultSet = await client.query({
      query: bound.sql,
      format: "JSONCompactEachRowWithNamesAndTypes",
      query_params: bound.queryParams,
      clickhouse_settings: {
        readonly: "1",
        max_execution_time: DEFAULT_READONLY_LIMITS.timeoutMs / 1000,
        output_format_json_quote_64bit_integers: 1,
        output_format_json_quote_decimals: 1,
      },
    });
  } catch (error) {
    throw mapClickHouseError(error);
  }
  let columns: string[] | null = null;
  let typesRead = false;
  const rows: (string | null)[][] = [];
  let keptBytes = 0;
  let truncated = false;
  try {
    let stop = false;
    for await (const chunk of resultSet.stream()) {
      for (const row of chunk) {
        const parsed: unknown = row.json();
        if (!Array.isArray(parsed)) {
          throw new AppError("query_failed", 400, "query_failed");
        }
        if (columns === null) {
          columns = parsed.map((value) => String(value ?? ""));
          continue;
        }
        if (!typesRead) {
          typesRead = true;
          continue;
        }
        if (rows.length >= limits.maxRows) {
          truncated = true;
          stop = true;
          break;
        }
        const cells = parsed.map((value) =>
          formatDatabaseCell(value, "clickhouse"),
        );
        const size = Buffer.byteLength(JSON.stringify(cells));
        if (keptBytes + size > limits.maxBytes) {
          truncated = true;
          stop = true;
          break;
        }
        keptBytes += size;
        rows.push(cells);
      }
      if (stop) break;
    }
  } catch (error) {
    throw mapClickHouseError(error);
  } finally {
    try {
      resultSet.close();
    } catch {
      // Stream already closed.
    }
  }
  if (columns === null || columns.length === 0) {
    throw new AppError("read_only_statement", 400, "read_only_statement");
  }
  return {
    columns,
    rows,
    truncated,
    rowCount: rows.length,
    elapsedMs: elapsedSince(start),
  };
}

export async function runClickHouseQuery(
  target: DatabaseEngineTarget,
  input: DatabaseQueryInput,
  limits?: DatabaseRowLimits,
): Promise<DatabaseQueryResult> {
  return readClickHouseRows(target, input, limits);
}

function summaryCount(value: unknown): number {
  const count = Number(value ?? 0);
  return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
}

export async function runClickHouseExecute(
  target: DatabaseEngineTarget,
  input: DatabaseQueryInput,
): Promise<DatabaseQueryResult> {
  const start = performance.now();
  const params = validateDatabaseParams(input.params);
  const bound = bindClickHouseQuery(input.sql, params);
  const client = clickhouseClientOf(target.dsn);
  let summary;
  try {
    const result = await client.command({
      query: bound.sql,
      query_params: bound.queryParams,
      clickhouse_settings: {
        max_execution_time: DEFAULT_READONLY_LIMITS.timeoutMs / 1000,
      },
    });
    summary = result.summary;
  } catch (error) {
    throw mapClickHouseError(error);
  }
  return {
    columns: [],
    rows: [],
    truncated: false,
    rowCount: 0,
    elapsedMs: elapsedSince(start),
    affected: summaryCount(summary?.written_rows),
  };
}

export async function describeClickHouseTables(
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
  const conditions = ["database = ?"];
  const params: unknown[] = [schemaOf(target)];
  if (opts.search !== undefined && opts.search !== "") {
    conditions.push("lower(name) LIKE concat('%', lower(?), '%')");
    params.push(opts.search);
  }
  if (target.allowedTables.length > 0) {
    conditions.push(`name IN (${target.allowedTables.map(() => "?").join(", ")})`);
    params.push(...target.allowedTables);
  }
  const result = await readClickHouseRows(target, {
    sql: `select name from system.tables where ${conditions.join(" and ")}
      order by name limit ${DEFAULT_READONLY_LIMITS.maxRows + 1} offset ${offset}`,
    params,
  });
  const names = result.rows.map((row) => String(row[0] ?? ""));
  const truncated = names.length > DEFAULT_READONLY_LIMITS.maxRows;
  return {
    items: names
      .slice(0, DEFAULT_READONLY_LIMITS.maxRows)
      .map((name) => ({ name })),
    truncated,
    offset,
  };
}

async function clickHouseTableExists(
  target: DatabaseEngineTarget,
  table: string,
): Promise<boolean> {
  const result = await readClickHouseRows(target, {
    sql: "select name from system.tables where database = ? and name = ? limit 1",
    params: [schemaOf(target), table],
  });
  return result.rows.length > 0;
}

export async function describeClickHouseColumns(
  target: DatabaseEngineTarget,
  table: string,
): Promise<DatabaseColumnInfo[]> {
  if (target.allowedTables.length > 0 && !target.allowedTables.includes(table)) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  if (!(await clickHouseTableExists(target, table))) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  const result = await readClickHouseRows(target, {
    sql: `select name, type, is_in_primary_key from system.columns
      where database = ? and table = ? order by position`,
    params: [schemaOf(target), table],
  });
  if (result.rows.length === 0) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  return result.rows.map((row) => {
    const dataType = String(row[1] ?? "");
    return {
      name: String(row[0] ?? ""),
      dataType,
      nullable: dataType.includes("Nullable("),
      primaryKey: Number(row[2] ?? 0) > 0,
    };
  });
}

export async function readClickHouseTableRows(
  target: DatabaseEngineTarget,
  table: string,
  offset: number,
  limit: number,
): Promise<DatabaseRowPage> {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new AppError("invalid_argument", 400, "invalid_offset");
  }
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > DEFAULT_READONLY_LIMITS.maxRows
  ) {
    throw new AppError("invalid_argument", 400, "limit_must_be_1_to_200");
  }
  if (target.allowedTables.length > 0 && !target.allowedTables.includes(table)) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  if (!(await clickHouseTableExists(target, table))) {
    throw new AppError("table_not_allowed", 400, "table_not_allowed");
  }
  const result = await readClickHouseRows(target, {
    sql: `select * from ${quoteIdentifier(schemaOf(target))}.${quoteIdentifier(table)}
      limit ${limit} offset ${offset}`,
  });
  return { columns: result.columns, rows: result.rows };
}

export async function testClickHouseEngine(
  target: DatabaseEngineTarget,
): Promise<DatabaseTestResult> {
  const start = performance.now();
  const versionResult = await readClickHouseRows(target, {
    sql: "select version() as version",
  });
  const version = String(versionResult.rows[0]?.[0] ?? "");
  const tables = await describeClickHouseTables(target, {});
  return {
    version,
    tableCount: tables.items.length,
    tablesTruncated: tables.truncated,
    elapsedMs: elapsedSince(start),
  };
}

export const clickhouseDatabaseDriverAdapter: DatabaseDriverAdapter = {
  driver: "clickhouse",
  dsnSchemes: ["clickhouse", "clickhouses"],
  quoteIdentifier,
  placeholder: () => "?",
  fingerprintMaterial: urlFingerprintMaterial,
  runQuery: runClickHouseQuery,
  runExecute: runClickHouseExecute,
  describeTables: describeClickHouseTables,
  describeColumns: describeClickHouseColumns,
  readRows: readClickHouseTableRows,
  test: testClickHouseEngine,
  close: closeClickHouseClients,
};
