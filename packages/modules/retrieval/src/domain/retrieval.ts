export type RetrievalMode = "fast" | "adaptive" | "agentic";

export type RetrievalDegradation =
  | "rerank_unavailable"
  | "vector_unavailable"
  | "timeout_partial"
  | "all_retrievers_failed"
  | "skipped_spaces"
  | "mode_fast_fallback"
  | "qa_unavailable";

export interface RetrievalInput {
  orgId: number;
  namespaceIds: number[];
  query: string;
  mode?: RetrievalMode | undefined;
  topK?: number | undefined;
  includeEvidence?: boolean | undefined;
  aclSubject: { type: "user" | "api_key"; id: number };
}

export interface RetrievalEvidenceRef {
  publicId: string;
  type: string;
  page: number | null;
  blockId: string;
}

export interface RetrievalItem {
  passageId: number;
  passagePublicId: string;
  documentId: number;
  documentPublicId: string;
  documentVersionId: number;
  documentVersionPublicId: string;
  namespaceId: number;
  content: string;
  contentType: string;
  /** Passage creation time; absent on non-search items. */
  createdAt?: Date | undefined;
  /** Token count recorded at indexing time. */
  tokenCount?: number | undefined;
  pageStart: number | null;
  pageEnd: number | null;
  scores: {
    recall: number;
    rerank: number | null;
    final: number;
  };
  evidence: RetrievalEvidenceRef[];
}

export interface RetrievalOutput {
  mode: "fast";
  degraded: RetrievalDegradation[];
  tookMs: number;
  items: RetrievalItem[];
}
