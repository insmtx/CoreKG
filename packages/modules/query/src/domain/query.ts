import { createHash } from "node:crypto";

export const QUERY_SOURCE_KINDS = [
  "internal_knowledge",
  "internal_memory",
  "database_connection",
  "object_files",
  "olap",
  "saas_api",
  "plugin",
] as const;

export type QuerySourceKind = (typeof QUERY_SOURCE_KINDS)[number];

export const QUERY_DEFAULT_TIMEOUT_MS = 15_000;
export const QUERY_MAX_TIMEOUT_MS = 60_000;
export const QUERY_MAX_ROWS = 1_000;
export const QUERY_MAX_BYTES = 5 * 1024 * 1024;
export const QUERY_MAX_TARGETS = 8;
export const QUERY_MAX_CONCURRENCY = 4;
export const QUERY_REQUEST_SUMMARY_MAX = 2048;

export interface QueryResultLimits {
  maxRows: number;
  maxBytes: number;
  timeoutMs: number;
}

export interface QuerySourceDescriptor {
  kind: QuerySourceKind;
  sourcePublicId: string;
  displayName: string;
  capabilities: Record<string, unknown>;
  limits: QueryResultLimits;
}

export interface QueryPrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number;
  sysRole?: string;
}

/** Resolved query_sources row handed to adapters so they never back-query (R3). */
export interface QuerySourceBinding {
  publicId: string;
  sourceKind: QuerySourceKind;
  ownerKey: string;
  capabilities: Record<string, unknown>;
}

export interface QueryExecutionInput {
  orgId: number;
  namespaceId: number;
  sourcePublicId: string;
  source: QuerySourceBinding;
  principal: QueryPrincipal;
  agentId?: number;
  query?: string;
  params?: unknown[];
  input?: Record<string, unknown>;
  signal?: AbortSignal;
  limits: QueryResultLimits;
}

export interface QueryExecutionResult {
  columns: string[];
  rows: Array<Array<string | null>>;
  rowCount: number;
  bytesReturned: number;
  truncated: boolean;
  elapsedMs: number;
}

export interface QuerySourcePort {
  readonly kind: QuerySourceKind;
  describe(input: { orgId: number; namespaceId: number; sourcePublicId: string }): Promise<QuerySourceDescriptor>;
  execute(input: QueryExecutionInput): Promise<QueryExecutionResult>;
}

export interface CanonicalQueryRequest {
  mode: "single" | "aggregate";
  targets: Array<{
    sourceId: string;
    query?: string;
    params?: unknown[];
    input?: Record<string, unknown>;
  }>;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) {
        out[key] = canonicalize(source[key]);
      }
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: object keys sorted recursively, array order preserved. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** SHA-256 over the full canonical request; params/query values are hashed, never stored. */
export function canonicalRequestHash(request: CanonicalQueryRequest): string {
  return createHash("sha256").update(canonicalJson(request)).digest("hex");
}

/**
 * Audit-safe summary: mode, source public ids and which fields each target
 * used — never query text, params values or input values (design §6.4).
 */
export function buildRequestSummary(
  mode: CanonicalQueryRequest["mode"],
  targets: CanonicalQueryRequest["targets"],
): string {
  const parts = targets.map((target) => {
    const fields: string[] = [];
    if (target.query !== undefined) {
      fields.push("query");
    }
    if (target.params !== undefined) {
      fields.push("params");
    }
    if (target.input !== undefined) {
      fields.push(`input[${Object.keys(target.input).sort().join("+")}]`);
    }
    return fields.length > 0 ? `${target.sourceId}(${fields.join(",")})` : target.sourceId;
  });
  const summary = `${mode} targets=[${parts.join(", ")}]`;
  // varchar(2048) counts characters; UTF-16 units >= chars, so slicing is safe.
  return summary.length > QUERY_REQUEST_SUMMARY_MAX ? summary.slice(0, QUERY_REQUEST_SUMMARY_MAX) : summary;
}

const serializedBytes = (columns: string[], rows: QueryExecutionResult["rows"]): number =>
  Buffer.byteLength(JSON.stringify({ columns, rows }), "utf8");

/** Enforce maxRows then maxBytes of the serialized {columns, rows}, dropping trailing rows. */
export function truncateResult(
  result: QueryExecutionResult,
  limits: { maxRows: number; maxBytes: number },
): QueryExecutionResult {
  let rows = result.rows.slice(0, limits.maxRows);
  let truncated = result.truncated || rows.length < result.rows.length;
  while (rows.length > 0 && serializedBytes(result.columns, rows) > limits.maxBytes) {
    rows = rows.slice(0, rows.length - 1);
    truncated = true;
  }
  return {
    columns: result.columns,
    rows,
    rowCount: rows.length,
    bytesReturned: serializedBytes(result.columns, rows),
    truncated,
    elapsedMs: result.elapsedMs,
  };
}
