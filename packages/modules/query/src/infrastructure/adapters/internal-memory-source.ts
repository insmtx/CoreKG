import { AppError } from "@corekg/framework";
import {
  DEFAULT_RECALL_TOP_K,
  MEMORY_SCOPES,
  type MemoryActor,
  type MemoryRecallPort,
  type MemoryRecallQuery,
  type MemoryScopeType,
} from "@corekg/memory";
import {
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  truncateResult,
  type QueryExecutionInput,
  type QueryExecutionResult,
  type QueryPrincipal,
  type QuerySourceDescriptor,
  type QuerySourcePort,
} from "../../domain/query.js";

const COLUMNS = ["memory_id", "scope", "type", "content", "confidence"];

/** Same 1..100 window MemoryRecallService clamps topK to (MAX_RECALL_TOP_K). */
const TOP_K_MAX = 100;

const INVALID_PARAMS = (): AppError => new AppError("invalid_params", 400, "invalid_params");

const requireApiKeyId = (principal: QueryPrincipal): number => {
  if (principal.apiKeyId === undefined) {
    throw new AppError("api_key_principal_required", 403, "api_key_principal_required");
  }
  return principal.apiKeyId;
};

const sourceFailed = (): AppError => new AppError("query_source_failed", 502, "query_source_failed");

const isScope = (value: unknown): value is MemoryScopeType =>
  typeof value === "string" && (MEMORY_SCOPES as readonly string[]).includes(value);

/** input.input carries the named options: `{ scopes?, top_k? }`; anything else is rejected. */
function parseOptions(raw: Record<string, unknown> | undefined): { scopes?: MemoryScopeType[]; topK?: number } {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw INVALID_PARAMS();
  for (const key of Object.keys(raw)) {
    if (key !== "scopes" && key !== "top_k") throw INVALID_PARAMS();
  }
  const out: { scopes?: MemoryScopeType[]; topK?: number } = {};
  if (raw["scopes"] !== undefined) {
    const scopes = raw["scopes"];
    if (!Array.isArray(scopes) || !scopes.every(isScope)) throw INVALID_PARAMS();
    out.scopes = scopes;
  }
  if (raw["top_k"] !== undefined) {
    const topK = raw["top_k"];
    if (typeof topK !== "number" || !Number.isInteger(topK) || topK < 1 || topK > TOP_K_MAX) {
      throw INVALID_PARAMS();
    }
    out.topK = topK;
  }
  return out;
}

/**
 * Federated-query adapter over agent memory recall: exposes items as
 * (memory_id, scope, type, content, confidence) rows using public ids only.
 */
export class InternalMemorySource implements QuerySourcePort {
  readonly kind = "internal_memory" as const;

  constructor(private readonly deps: { recall: Pick<MemoryRecallPort, "recall"> }) {}

  async describe(input: {
    orgId: number;
    namespaceId: number;
    sourcePublicId: string;
  }): Promise<QuerySourceDescriptor> {
    return {
      kind: this.kind,
      sourcePublicId: input.sourcePublicId,
      displayName: "Agent memory",
      capabilities: {},
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: QUERY_DEFAULT_TIMEOUT_MS },
    };
  }

  async execute(input: QueryExecutionInput): Promise<QueryExecutionResult> {
    const query = input.query?.trim() ?? "";
    if (query === "") {
      throw new AppError("query_required", 400, "query_required");
    }
    const options = parseOptions(input.input);
    const principal = input.principal;
    if (principal.kind === "api_key") requireApiKeyId(principal);
    const actor: MemoryActor = {
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      userId: principal.userId,
      ...(principal.apiKeyId === undefined ? {} : { apiKeyId: principal.apiKeyId }),
      ...(principal.sysRole === undefined ? {} : { sysRole: principal.sysRole }),
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
    };
    // An explicit empty scope list would recall nothing; omit so the service
    // default (user + namespace, plus agent scopes when an agent is active).
    const scopes = options.scopes === undefined || options.scopes.length === 0 ? undefined : options.scopes;
    const recallInput: MemoryRecallQuery = {
      query,
      ...(scopes === undefined ? {} : { scopes }),
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      topK: Math.min(input.limits.maxRows, options.topK ?? DEFAULT_RECALL_TOP_K),
    };
    const started = Date.now();
    let outcome: Awaited<ReturnType<Pick<MemoryRecallPort, "recall">["recall"]>>;
    try {
      outcome = await this.deps.recall.recall(actor, recallInput);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw sourceFailed();
    }
    const rows = outcome.items.map(({ item }) => [
      item.publicId,
      item.scopeType,
      item.memoryType,
      item.content,
      String(item.confidence),
    ]);
    return truncateResult(
      {
        columns: [...COLUMNS],
        rows,
        rowCount: rows.length,
        bytesReturned: 0,
        truncated: false,
        elapsedMs: Math.max(0, Date.now() - started),
      },
      input.limits,
    );
  }
}
