import {
  retrievalQuerySchema,
  type RetrievalQueryRequest,
  type RetrievalQueryResponse,
} from "@corekg/contracts";

export type { RetrievalQueryRequest, RetrievalQueryResponse };

export type RetrievalMode = "semantic" | "exact" | "fast" | "adaptive" | "agentic";

export interface EvaluationRetrievalRequest {
  query: string;
  namespaceIds: string[];
  filters: Record<string, unknown>;
  topK: number;
  mode?: RetrievalMode;
}

/** Injected retrieval boundary; the HTTP adapter calls 4.1 `/v3/retrieval/query`. */
export interface EvaluationRetrievalPort {
  query(request: EvaluationRetrievalRequest): Promise<RetrievalQueryResponse>;
}

/** Maps the evaluation port request onto the 4.1 retrieval request contract. */
export function toRetrievalQueryRequest(
  input: EvaluationRetrievalRequest,
): RetrievalQueryRequest {
  return retrievalQuerySchema.parse({
    namespace_ids: input.namespaceIds,
    query: input.query,
    top_k: input.topK,
    include_evidence: true,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
  });
}
