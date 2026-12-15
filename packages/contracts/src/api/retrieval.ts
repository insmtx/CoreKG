import { z } from "zod";

/** Public request: namespace public ids and the query. Org comes from the credential. */
export const retrievalQuerySchema = z
  .object({
    namespace_ids: z.array(z.string().min(1)).min(1).max(50).optional(),
    /** @deprecated use namespace_ids */
    space_public_ids: z.array(z.string().min(1)).min(1).max(50).optional(),
    query: z.string().trim().min(1).max(2000),
    mode: z.enum(["fast", "adaptive", "agentic"]).optional(),
    top_k: z.number().int().min(1).max(100).optional(),
    include_evidence: z.boolean().optional(),
  })
  .refine((value) => value.namespace_ids !== undefined || value.space_public_ids !== undefined, {
    message: "namespace_ids is required",
    path: ["namespace_ids"],
  });

/** Internal request: numeric ids plus the ACL subject, no bearer token. */
export const internalRetrievalQuerySchema = z
  .object({
    org_id: z.number().int().positive(),
    namespace_ids: z.array(z.number().int().positive()).min(1).max(50).optional(),
    /** @deprecated use namespace_ids */
    space_ids: z.array(z.number().int().positive()).min(1).max(50).optional(),
    subject_type: z.enum(["user", "api_key"]),
    subject_id: z.number().int().positive(),
    query: z.string().trim().min(1).max(2000),
    mode: z.enum(["fast", "adaptive", "agentic"]).optional(),
    top_k: z.number().int().min(1).max(100).optional(),
    include_evidence: z.boolean().optional(),
  })
  .refine((value) => value.namespace_ids !== undefined || value.space_ids !== undefined, {
    message: "namespace_ids is required",
    path: ["namespace_ids"],
  });

export type RetrievalQueryRequest = z.infer<typeof retrievalQuerySchema>;
export type InternalRetrievalQueryRequest = z.infer<typeof internalRetrievalQuerySchema>;

export type RetrievalDegradationName =
  | "rerank_unavailable"
  | "vector_unavailable"
  | "timeout_partial"
  | "all_retrievers_failed"
  | "skipped_spaces"
  | "mode_fast_fallback"
  | "qa_unavailable";

export interface RetrievalScores {
  recall: number;
  rerank: number | null;
  final: number;
}

export interface RetrievalEvidenceResponse {
  public_id: string;
  type: string;
  page: number | null;
  block_id: string;
}

/** Public item: no internal auto-increment ids leave the boundary. */
export interface RetrievalItemResponse {
  passage_public_id: string;
  document_public_id: string;
  document_version_public_id: string;
  namespace_id?: string;
  content: string;
  content_type: string;
  page_start: number | null;
  page_end: number | null;
  scores: RetrievalScores;
  evidence: RetrievalEvidenceResponse[];
}

export interface RetrievalQueryResponse {
  mode: "fast";
  degraded: RetrievalDegradationName[];
  took_ms: number;
  trace_id: string;
  items: RetrievalItemResponse[];
}

/** Internal item keeps numeric ids for Context and other in-cluster callers. */
export interface InternalRetrievalItemResponse {
  passage_id: number;
  passage_public_id: string;
  document_id: number;
  document_public_id: string;
  document_version_id: number;
  document_version_public_id: string;
  namespace_id?: number;
  /** @deprecated use namespace_id */
  space_id: number;
  content: string;
  content_type: string;
  page_start: number | null;
  page_end: number | null;
  scores: RetrievalScores;
  evidence: RetrievalEvidenceResponse[];
}

export interface InternalRetrievalQueryResponse {
  mode: "fast";
  degraded: RetrievalDegradationName[];
  took_ms: number;
  items: InternalRetrievalItemResponse[];
}
