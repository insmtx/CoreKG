import {
  AppError,
  assertPublicHttpUrl,
  isAllowedSourceRef,
} from "@corekg/framework";
import {
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_TIMEOUT_MS,
  truncateResult,
  type QueryExecutionInput,
  type QueryExecutionResult,
  type QuerySourceDescriptor,
  type QuerySourcePort,
} from "../../domain/query.js";

export interface SaasApiSourceDeps {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
}

const INVALID_CAPS = (): AppError =>
  new AppError("invalid_source_capabilities", 400, "invalid_source_capabilities");
const INVALID_URL = (): AppError => new AppError("invalid_url", 400, "invalid_url");
const INVALID_PARAMS = (): AppError => new AppError("invalid_params", 400, "invalid_params");
const SECRET_MISSING = (): AppError =>
  new AppError("query_source_secret_missing", 500, "query_source_secret_missing");
const REDIRECT = (): AppError => new AppError("query_source_redirect", 502, "query_source_redirect");
const HTTP_ERROR = (): AppError =>
  new AppError("query_source_http_error", 502, "query_source_http_error");
const TOO_LARGE = (): AppError =>
  new AppError("query_source_response_too_large", 502, "query_source_response_too_large");
const INVALID_RESPONSE = (): AppError =>
  new AppError("query_source_invalid_response", 502, "query_source_invalid_response");
const TIMED_OUT = (): AppError => new AppError("query_timeout", 504, "query_timeout");
const REQUEST_FAILED = (): AppError =>
  new AppError("query_source_request_failed", 502, "query_source_request_failed");

const TIMEOUT_MS_MIN = 100;

/** Shared with the plugin adapter's capability-block check. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: string }).name === "AbortError"
  );
}

/** null | string | number/boolean as String | anything else as JSON text. */
function normalizeCell(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

/** Clamp every row to the declared column width (short rows pad with null). */
function normalizeRow(row: unknown[], columns: string[]): Array<string | null> {
  return columns.map((_, index) => normalizeCell(row[index]));
}

const isColumns = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((column) => typeof column === "string");

/** Own-property dot traversal through plain objects only. */
function dotPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, key)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

/**
 * Shared JSON→table mapping for the SaaS and plugin adapters (R9): a direct
 * {columns, rows} object, an array of records, or rows under rows_path /
 * body.items / body.rows with columns from columns_path / body.columns.
 * shortcut: pagination is not implemented; v1 reads a single page.
 */
export function tableFromJsonValue(
  value: unknown,
  mapping?: unknown,
): { columns: string[]; rows: Array<Array<string | null>> } | null {
  const rowsPath =
    isPlainObject(mapping) && typeof mapping.rows_path === "string" ? mapping.rows_path : undefined;
  const columnsPath =
    isPlainObject(mapping) && typeof mapping.columns_path === "string"
      ? mapping.columns_path
      : undefined;
  if (
    isPlainObject(value) &&
    isColumns(value.columns) &&
    Array.isArray(value.rows) &&
    value.rows.every(Array.isArray)
  ) {
    const columns = [...value.columns];
    return { columns, rows: value.rows.map((row) => normalizeRow(row, columns)) };
  }
  let records: unknown[] | null = null;
  let columns: string[] | undefined;
  if (Array.isArray(value)) {
    records = value;
  } else if (isPlainObject(value)) {
    if (rowsPath !== undefined && Array.isArray(dotPath(value, rowsPath))) {
      records = dotPath(value, rowsPath) as unknown[];
    }
    if (records === null && Array.isArray(value.items)) {
      records = value.items;
    }
    if (records === null && Array.isArray(value.rows)) {
      records = value.rows;
    }
    if (columnsPath !== undefined && isColumns(dotPath(value, columnsPath))) {
      columns = dotPath(value, columnsPath) as string[];
    }
    if (columns === undefined && isColumns(value.columns)) {
      columns = value.columns;
    }
  }
  if (records === null) {
    return null;
  }
  if (records.length === 0) {
    return { columns: columns ?? [], rows: [] };
  }
  const first = records[0];
  if (Array.isArray(first)) {
    if (columns === undefined) {
      return null;
    }
    if (!records.every(Array.isArray)) {
      return null;
    }
    return { columns, rows: records.map((row) => normalizeRow(row as unknown[], columns)) };
  }
  if (isPlainObject(first)) {
    if (!records.every(isPlainObject)) {
      return null;
    }
    const names = Object.keys(first);
    return {
      columns: names,
      rows: records.map((record) => names.map((name) => normalizeCell((record as Record<string, unknown>)[name]))),
    };
  }
  return null;
}

/** Streamed read with a byte cap; falls back to text() for body-less fakes. */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (body !== null && body !== undefined && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done === true) {
        break;
      }
      if (value === undefined) {
        continue;
      }
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw TOO_LARGE();
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw TOO_LARGE();
  }
  return text;
}

/**
 * Federated-query adapter over external SaaS/API endpoints. The endpoint must
 * be public http(s); the bearer token lives only in a SOURCE_* env var and
 * neither the URL, the secret nor the raw body ever reach an error or result.
 */
export class SaasApiSource implements QuerySourcePort {
  readonly kind = "saas_api" as const;

  private readonly fetchFn: typeof fetch;
  private readonly env: Record<string, string | undefined>;

  constructor(deps: SaasApiSourceDeps = {}) {
    // Arrow wrapper keeps globalThis.fetch away from the illegal-invocation trap.
    this.fetchFn = deps.fetch ?? ((...args) => globalThis.fetch(...args));
    this.env = deps.env ?? process.env;
  }

  async describe(input: {
    orgId: number;
    namespaceId: number;
    sourcePublicId: string;
  }): Promise<QuerySourceDescriptor> {
    return {
      kind: this.kind,
      sourcePublicId: input.sourcePublicId,
      displayName: "SaaS API",
      capabilities: {},
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: QUERY_DEFAULT_TIMEOUT_MS },
    };
  }

  async execute(input: QueryExecutionInput): Promise<QueryExecutionResult> {
    const capabilities = input.source.capabilities;
    const endpoint = capabilities.endpoint;
    if (typeof endpoint !== "string" || endpoint.trim() === "") {
      throw INVALID_CAPS();
    }
    let url: URL;
    try {
      url = assertPublicHttpUrl(endpoint.trim());
    } catch {
      throw INVALID_URL();
    }
    const method = capabilities.method ?? "GET";
    if (method !== "GET" && method !== "POST") {
      throw INVALID_CAPS();
    }
    const secretRef = capabilities.secret_ref;
    if (typeof secretRef !== "string" || !isAllowedSourceRef(secretRef)) {
      throw INVALID_CAPS();
    }
    const timeoutCap = capabilities.timeout_ms;
    if (
      timeoutCap !== undefined &&
      (typeof timeoutCap !== "number" ||
        !Number.isInteger(timeoutCap) ||
        timeoutCap < TIMEOUT_MS_MIN ||
        timeoutCap > QUERY_MAX_TIMEOUT_MS)
    ) {
      throw INVALID_CAPS();
    }
    const mapping = capabilities.response_mapping;
    if (mapping !== undefined && !isPlainObject(mapping)) {
      throw INVALID_CAPS();
    }
    if (mapping !== undefined) {
      for (const key of ["rows_path", "columns_path"]) {
        const value = mapping[key];
        if (value !== undefined && (typeof value !== "string" || value === "")) {
          throw INVALID_CAPS();
        }
      }
    }
    const secret = this.env[secretRef];
    if (secret === undefined || secret === "") {
      throw SECRET_MISSING();
    }
    if (method === "GET") {
      if (input.query !== undefined) {
        url.searchParams.set("q", input.query);
      }
      for (const value of input.params ?? []) {
        if (value === null || value === undefined) {
          continue;
        }
        const type = typeof value;
        if (type !== "string" && type !== "number" && type !== "boolean") {
          throw INVALID_PARAMS();
        }
        url.searchParams.append("p", String(value));
      }
    }
    const timeoutMs = Math.min(
      input.limits.timeoutMs,
      typeof timeoutCap === "number" ? timeoutCap : Number.POSITIVE_INFINITY,
    );
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref();
    const onExternalAbort = (): void => controller.abort();
    if (input.signal !== undefined) {
      if (input.signal.aborted) {
        controller.abort();
      } else {
        input.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
    const headers: Record<string, string> = { authorization: `Bearer ${secret}` };
    if (method === "POST") {
      headers["content-type"] = "application/json";
    }
    const started = Date.now();
    try {
      const response = await this.fetchFn(url.toString(), {
        method,
        headers,
        ...(method === "POST"
          ? {
              body: JSON.stringify({
                query: input.query,
                params: input.params,
                input: input.input,
              }),
            }
          : {}),
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        throw REDIRECT();
      }
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => undefined);
        throw HTTP_ERROR();
      }
      const text = await readCapped(response, Math.min(input.limits.maxBytes, QUERY_MAX_BYTES));
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw INVALID_RESPONSE();
      }
      const table = tableFromJsonValue(parsed, mapping);
      if (table === null) {
        throw INVALID_RESPONSE();
      }
      return truncateResult(
        {
          columns: table.columns,
          rows: table.rows,
          rowCount: table.rows.length,
          bytesReturned: 0,
          truncated: false,
          elapsedMs: Math.max(0, Date.now() - started),
        },
        input.limits,
      );
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (timedOut || isAbortError(error)) {
        throw TIMED_OUT();
      }
      throw REQUEST_FAILED();
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
