import {
  AppError,
  createId,
  getRequestContext,
  PostgresOutboxWriter,
  withTransaction,
  writeAuditLog,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import {
  buildRequestSummary,
  canonicalRequestHash,
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_BYTES,
  QUERY_MAX_CONCURRENCY,
  QUERY_MAX_ROWS,
  QUERY_MAX_TARGETS,
  QUERY_MAX_TIMEOUT_MS,
  truncateResult,
  type QueryExecutionResult,
  type QueryPrincipal,
  type QuerySourceBinding,
  type QuerySourcePort,
} from "../domain/query.js";
import type { QuerySourceRegistry } from "./query-source-registry.js";
import type { QuerySourceService } from "./query-source-service.js";
import type {
  QueryRepository,
  QueryRun,
  QuerySource,
  Trx,
} from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const INVALID_TARGETS = (): AppError =>
  new AppError("invalid_targets", 400, "invalid_targets");
const API_KEY_REQUIRED = (): AppError =>
  new AppError("api_key_principal_required", 403, "api_key_principal_required");

export interface QueryActor {
  orgId: number;
  namespaceId: number;
  principal: QueryPrincipal;
}

export interface QueryTarget {
  sourceId: string;
  query?: string;
  params?: unknown[];
  input?: Record<string, unknown>;
}

export interface ExecuteQueryInput {
  mode: "single" | "aggregate";
  agentId?: number;
  targets: QueryTarget[];
}

/** Internal camelCase item; the route layer maps to the snake_case DTO (R6). */
export interface QueryRunItem {
  sourceId: string;
  status: "succeeded" | "failed";
  columns?: string[];
  rows?: QueryExecutionResult["rows"];
  rowCount?: number;
  bytesReturned?: number;
  truncated?: boolean;
  elapsedMs?: number;
  errorCode?: string;
}

export interface QueryRunResult {
  runPublicId: string;
  status: "succeeded" | "failed";
  items: QueryRunItem[];
  elapsedMs: number;
}

export interface QueryExecutionServiceDeps {
  db: Db;
  repository: QueryRepository;
  sources: QuerySourceService;
  registry: QuerySourceRegistry;
  now?: () => Date;
}

interface ResolvedTarget {
  target: QueryTarget;
  source: QuerySource;
  adapter: QuerySourcePort;
  timeoutMs: number;
}

type Outcome =
  | { kind: "ok"; result: QueryExecutionResult }
  | { kind: "error"; error: unknown }
  | { kind: "timeout" };

/**
 * Single-/multi-source execution with per-target isolation: bounded parallelism,
 * wall-clock timeouts that survive adapters ignoring the abort signal, result
 * truncation, and one append-only query_runs record plus audit/outbox per run.
 * Results are never persisted and error messages never leave the process (R6).
 */
export class QueryExecutionService {
  private readonly repository: QueryRepository;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: QueryExecutionServiceDeps) {
    this.repository = deps.repository;
    this.outbox = new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async execute(actor: QueryActor, input: ExecuteQueryInput): Promise<QueryRunResult> {
    const orgId = positiveInt(actor.orgId, "orgId");
    // query_runs enforces namespace_id > 0; org-level (0) runs do not exist.
    const namespaceId = positiveInt(actor.namespaceId, "namespaceId");
    if (input.mode !== "single" && input.mode !== "aggregate") {
      throw INVALID(`unknown mode: ${String(input.mode)}`);
    }
    const targets = Array.isArray(input.targets) ? input.targets : [];
    if (input.mode === "single" && targets.length !== 1) throw INVALID_TARGETS();
    if (targets.length < 1 || targets.length > QUERY_MAX_TARGETS) throw INVALID_TARGETS();
    const principal = actor.principal;
    if (principal.kind !== "user" && principal.kind !== "api_key") {
      throw INVALID(`unknown principal kind: ${String(principal.kind)}`);
    }
    if (input.agentId !== undefined) positiveInt(input.agentId, "agentId");
    if (principal.kind === "api_key") {
      if (principal.apiKeyId === undefined) throw API_KEY_REQUIRED();
    }
    const principalId = principal.kind === "api_key"
      ? positiveInt(principal.apiKeyId!, "apiKeyId")
      : positiveInt(principal.userId, "userId");

    // Preflight resolves every target before any adapter runs, so a bad target
    // aborts the whole request without executing (or recording) the good ones.
    const resolved: ResolvedTarget[] = [];
    for (const target of targets) {
      const source = await this.deps.sources.getForExecution(orgId, namespaceId, target.sourceId);
      const adapter = this.deps.registry.resolve(source.sourceKind);
      resolved.push({ target, source, adapter, timeoutMs: effectiveTimeoutMs(source) });
    }

    const started = Date.now();
    const items = await mapBounded(resolved, QUERY_MAX_CONCURRENCY, (entry) =>
      this.runTarget(orgId, namespaceId, principal, input.agentId, entry),
    );
    const elapsedMs = Math.max(0, Date.now() - started);

    const succeededCount = items.filter((item) => item.status === "succeeded").length;
    const failedCount = items.length - succeededCount;
    const rowCount = sum(items, "rowCount");
    const bytesReturned = sum(items, "bytesReturned");
    const truncated = items.some((item) => item.truncated === true);
    const status = failedCount === 0 ? "succeeded" : "failed";
    const errorCode = items.find((item) => item.errorCode !== undefined)?.errorCode ?? null;

    const run = await withTransaction(this.deps.db, async (trx): Promise<QueryRun> => {
      const inserted = await this.repository.insertRun(trx, {
        publicId: createId(),
        orgId,
        namespaceId,
        principalKind: principal.kind,
        principalId,
        agentId: input.agentId ?? null,
        runKind: input.mode,
        sourceIds: resolved.map((entry) => entry.source.id),
        requestSummary: buildRequestSummary(input.mode, targets),
        requestSha256: canonicalRequestHash({ mode: input.mode, targets }),
        status,
        rowCount,
        bytesReturned,
        elapsedMs,
        truncated,
        errorCode,
      });
      await this.record(trx, inserted, {
        targetCount: targets.length,
        succeededCount,
        failedCount,
        rowCount,
        bytesReturned,
        elapsedMs,
        truncated,
        errorCode,
      });
      return inserted;
    });

    return { runPublicId: run.publicId, status, items, elapsedMs };
  }

  /** Execution-record listings for the run history UI (T5 routes). */
  async listRuns(
    actor: Pick<QueryActor, "orgId" | "namespaceId">,
    input: { limit?: number; offset?: number },
  ): Promise<QueryRun[]> {
    const orgId = positiveInt(actor.orgId, "orgId");
    const namespaceId = positiveInt(actor.namespaceId, "namespaceId");
    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;
    positiveInt(limit, "limit");
    nonNegativeInt(offset, "offset");
    if (limit > 200) throw INVALID("limit must be 1..200");
    return this.repository.listRuns(this.deps.db, { orgId, namespaceId, limit, offset });
  }

  private async runTarget(
    orgId: number,
    namespaceId: number,
    principal: QueryPrincipal,
    agentId: number | undefined,
    entry: ResolvedTarget,
  ): Promise<QueryRunItem> {
    const { target, source, adapter, timeoutMs } = entry;
    const controller = new AbortController();
    const started = Date.now();
    // never rejects: a late adapter failure after a timeout must stay handled.
    // Promise.resolve() defers the call so a synchronous adapter throw lands in
    // the rejection branch instead of escaping runTarget.
    const job: Promise<Outcome> = Promise.resolve()
      .then(() =>
        adapter.execute({
          orgId,
          namespaceId,
          sourcePublicId: source.publicId,
          source: bindingOf(source),
          principal,
          ...(agentId === undefined ? {} : { agentId }),
          ...(target.query === undefined ? {} : { query: target.query }),
          ...(target.params === undefined ? {} : { params: target.params }),
          ...(target.input === undefined ? {} : { input: target.input }),
          signal: controller.signal,
          limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs },
        }),
      )
      .then(
        (result) => ({ kind: "ok" as const, result }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ kind: "timeout" });
      }, timeoutMs);
      timer.unref();
    });
    const outcome = await Promise.race([job, timeout]);
    if (timer !== undefined) clearTimeout(timer);
    const elapsedMs = Math.max(0, Date.now() - started);

    if (outcome.kind === "timeout") {
      return { sourceId: target.sourceId, status: "failed", errorCode: "query_timeout", elapsedMs };
    }
    if (outcome.kind === "error") {
      // Stable codes only: adapter messages may embed SQL, params or paths.
      const code = outcome.error instanceof AppError ? outcome.error.code : "query_source_failed";
      return { sourceId: target.sourceId, status: "failed", errorCode: code, elapsedMs };
    }
    // A malformed adapter result fails this item, never the whole run.
    try {
      const limited = truncateResult(outcome.result, { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES });
      return {
        sourceId: target.sourceId,
        status: "succeeded",
        columns: limited.columns,
        rows: limited.rows,
        rowCount: limited.rowCount,
        bytesReturned: limited.bytesReturned,
        truncated: limited.truncated,
        elapsedMs,
      };
    } catch {
      return { sourceId: target.sourceId, status: "failed", errorCode: "query_source_failed", elapsedMs };
    }
  }

  /** Run row + audit + outbox commit as one unit; metadata only, never payloads. */
  private async record(
    trx: Trx,
    run: QueryRun,
    counts: {
      targetCount: number;
      succeededCount: number;
      failedCount: number;
      rowCount: number;
      bytesReturned: number;
      elapsedMs: number;
      truncated: boolean;
      errorCode: string | null;
    },
  ): Promise<void> {
    await writeAuditLog(trx, {
      orgId: run.orgId,
      namespaceId: run.namespaceId,
      actorId: run.principalId,
      action: "query.run.executed",
      resourceType: "query_run",
      resourceId: run.id,
      after: {
        public_id: run.publicId,
        run_kind: run.runKind,
        target_count: counts.targetCount,
        succeeded_count: counts.succeededCount,
        failed_count: counts.failedCount,
        row_count: counts.rowCount,
        bytes_returned: counts.bytesReturned,
        elapsed_ms: counts.elapsedMs,
        truncated: counts.truncated,
        error_code: counts.errorCode,
      },
    });
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: "query.run.executed",
      event_version: 1,
      aggregate_type: "query_run",
      aggregate_id: String(run.id),
      aggregate_version: 1,
      org_id: String(run.orgId),
      namespace_id: String(run.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        run_id: String(run.id),
        run_kind: run.runKind,
        target_count: counts.targetCount,
        succeeded_count: counts.succeededCount,
        failed_count: counts.failedCount,
        row_count: counts.rowCount,
        bytes_returned: counts.bytesReturned,
        elapsed_ms: counts.elapsedMs,
        truncated: counts.truncated,
      },
    };
    await this.outbox.append(trx, event);
  }
}

const bindingOf = (source: QuerySource): QuerySourceBinding => ({
  publicId: source.publicId,
  sourceKind: source.sourceKind,
  ownerKey: source.ownerKey,
  capabilities: source.capabilities,
});

/** Capabilities may shorten the timeout but never past QUERY_MAX_TIMEOUT_MS. */
const effectiveTimeoutMs = (source: QuerySource): number => {
  const cap = source.capabilities.timeout_ms;
  const requested =
    typeof cap === "number" && Number.isInteger(cap) && cap > 0 ? cap : QUERY_DEFAULT_TIMEOUT_MS;
  return Math.min(QUERY_MAX_TIMEOUT_MS, requested);
};

const sum = (items: QueryRunItem[], field: "rowCount" | "bytesReturned"): number =>
  items.reduce((total, item) => total + (item[field] ?? 0), 0);

/** Worker pool over an index queue so results keep the input target order. */
async function mapBounded<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

function positiveInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0) throw INVALID(`${field} must be a positive integer`);
  return value;
}

function nonNegativeInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) throw INVALID(`${field} must be a non-negative integer`);
  return value;
}
