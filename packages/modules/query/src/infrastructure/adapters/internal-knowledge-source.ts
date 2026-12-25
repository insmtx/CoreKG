import { AppError } from "@corekg/framework";
import type { RetrievalInput, RetrievalOutput } from "@corekg/retrieval";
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

/** Structural slice of `RetrievalService.query` (R11); ACL is enforced inside retrieval. */
export interface RetrievalPort {
  query(input: RetrievalInput): Promise<RetrievalOutput>;
}

const COLUMNS = ["passage_id", "document_id", "content", "score"];

/** RetrievalService clamps topK at 100; one fetch covers the row budget. */
const MAX_TOP_K = 100;

const requireApiKeyId = (principal: QueryPrincipal): number => {
  if (principal.apiKeyId === undefined) {
    throw new AppError("api_key_principal_required", 403, "api_key_principal_required");
  }
  return principal.apiKeyId;
};

/** Fail without leaking upstream messages (they may embed SQL, paths or hosts). */
const sourceFailed = (): AppError => new AppError("query_source_failed", 502, "query_source_failed");

/**
 * Federated-query adapter over internal knowledge retrieval: exposes passages
 * as (passage_id, document_id, content, score) rows using public ids only.
 */
export class InternalKnowledgeSource implements QuerySourcePort {
  readonly kind = "internal_knowledge" as const;

  constructor(private readonly deps: { retrieval: RetrievalPort }) {}

  async describe(input: {
    orgId: number;
    namespaceId: number;
    sourcePublicId: string;
  }): Promise<QuerySourceDescriptor> {
    return {
      kind: this.kind,
      sourcePublicId: input.sourcePublicId,
      displayName: "Knowledge base",
      capabilities: {},
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: QUERY_DEFAULT_TIMEOUT_MS },
    };
  }

  async execute(input: QueryExecutionInput): Promise<QueryExecutionResult> {
    const query = input.query?.trim() ?? "";
    if (query === "") {
      throw new AppError("query_required", 400, "query_required");
    }
    const aclSubject: RetrievalInput["aclSubject"] = {
      type: input.principal.kind,
      id: input.principal.kind === "api_key" ? requireApiKeyId(input.principal) : input.principal.userId,
    };
    const started = Date.now();
    let output: RetrievalOutput;
    try {
      output = await this.deps.retrieval.query({
        orgId: input.orgId,
        namespaceIds: [input.namespaceId],
        query,
        aclSubject,
        topK: Math.min(input.limits.maxRows, MAX_TOP_K),
        includeEvidence: false,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw sourceFailed();
    }
    // This adapter exposes passages as rows; stored QA pairs are not passage rows.
    // scores.final is the public ranking value; internal numeric ids stay hidden.
    const rows = output.items.flatMap((item) =>
      item.kind === "passage"
        ? [[item.passagePublicId, item.documentPublicId, item.content, String(item.scores.final)]]
        : [],
    );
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
