import { z } from "zod";

export const retrievalModeSchema = z.enum([
  "semantic",
  "exact",
  "fast",
  "adaptive",
  "agentic",
]);

/** Knowledge kinds the caller wants; absent = all kinds. */
export const retrievalKnowledgeTypeSchema = z.enum([
  "document",
  "entity",
  "relation",
  "fact",
  "event",
]);

/** Public request: namespace public ids and the query. Org comes from the credential. */
export const retrievalQuerySchema = z.object({
  namespace_id: z.string().min(1),
  query: z.string().trim().min(1).max(2000),
  mode: retrievalModeSchema.optional(),
  top_k: z.number().int().min(1).max(100).optional(),
  include_evidence: z.boolean().optional(),
  knowledge_types: z.array(retrievalKnowledgeTypeSchema).min(1).optional(),
});

/** Internal request: numeric ids plus the ACL subject, no bearer token. */
export const internalRetrievalQuerySchema = z.object({
  org_id: z.number().int().positive(),
  namespace_id: z.number().int().positive(),
  subject_type: z.enum(["user", "api_key"]),
  subject_id: z.number().int().positive(),
  query: z.string().trim().min(1).max(2000),
  mode: retrievalModeSchema.optional(),
  top_k: z.number().int().min(1).max(100).optional(),
  include_evidence: z.boolean().optional(),
  knowledge_types: z.array(retrievalKnowledgeTypeSchema).min(1).optional(),
});

export type RetrievalQueryRequest = z.infer<typeof retrievalQuerySchema>;
export type InternalRetrievalQueryRequest = z.infer<typeof internalRetrievalQuerySchema>;

export type RetrievalDegradationName =
  | "rerank_unavailable"
  | "vector_unavailable"
  | "es_unavailable"
  | "timeout_partial"
  | "all_retrievers_failed"
  | "mode_fast_fallback"
  | "qa_unavailable"
  | "graph_unavailable"
  | "index_stale_fallback";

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

export interface RetrievalTableBlockResponse {
  header_rows: number;
  cells: string[][];
}

export interface RetrievalFigureBlockResponse {
  caption: string;
  image_url: string | null;
}

/** Structured IR block attached to a search hit for table/figure rendering. */
export interface RetrievalContentBlockResponse {
  block_id: string;
  type: string;
  page: number | null;
  bbox: [number, number, number, number] | null;
  text?: string;
  table?: RetrievalTableBlockResponse;
  figure?: RetrievalFigureBlockResponse;
}

export interface RetrievalPassageItemResponse {
  kind: "passage";
  passage_public_id: string;
  document_public_id: string;
  document_version_public_id: string;
  namespace_id: string;
  content: string;
  content_type: string;
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
  scores: RetrievalScores;
  evidence: RetrievalEvidenceResponse[];
  content_blocks?: RetrievalContentBlockResponse[] | undefined;
}

export interface RetrievalQaItemResponse {
  kind: "qa";
  qa_public_id: string;
  namespace_id: string;
  question: string;
  content: string;
  source_document_public_id?: string;
  source_sheet_public_id?: string;
  source_row?: number;
  scores: RetrievalScores;
}

/** Graph knowledge hit; evidence carries anchors only, never raw content. */
export interface RetrievalGraphItemResponse {
  kind: "entity" | "relation" | "fact" | "event";
  public_id: string;
  namespace_id: string;
  title: string;
  content: string;
  scores: RetrievalScores;
  evidence: RetrievalEvidenceResponse[];
}

/** Public item: no internal auto-increment ids leave the boundary. */
export type RetrievalItemResponse =
  | RetrievalPassageItemResponse
  | RetrievalQaItemResponse
  | RetrievalGraphItemResponse;

export interface RetrievalQueryResponse {
  mode: "semantic" | "exact";
  degraded: RetrievalDegradationName[];
  took_ms: number;
  trace_id: string;
  items: RetrievalItemResponse[];
}

export interface InternalRetrievalPassageItemResponse {
  kind: "passage";
  passage_id: number;
  passage_public_id: string;
  document_id: number;
  document_public_id: string;
  document_version_id: number;
  document_version_public_id: string;
  namespace_id: number;
  content: string;
  content_type: string;
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
  scores: RetrievalScores;
  evidence: RetrievalEvidenceResponse[];
  content_blocks?: RetrievalContentBlockResponse[] | undefined;
}

export interface InternalRetrievalQaItemResponse {
  kind: "qa";
  qa_public_id: string;
  namespace_id: number;
  question: string;
  content: string;
  source_document_public_id?: string;
  source_sheet_public_id?: string;
  source_row?: number;
  scores: RetrievalScores;
}

export interface InternalRetrievalGraphItemResponse {
  kind: "entity" | "relation" | "fact" | "event";
  public_id: string;
  namespace_id: number;
  title: string;
  content: string;
  scores: RetrievalScores;
  evidence: RetrievalEvidenceResponse[];
}

/** Internal item keeps numeric ids for Context and other in-cluster callers. */
export type InternalRetrievalItemResponse =
  | InternalRetrievalPassageItemResponse
  | InternalRetrievalQaItemResponse
  | InternalRetrievalGraphItemResponse;

export interface InternalRetrievalQueryResponse {
  mode: "semantic" | "exact";
  degraded: RetrievalDegradationName[];
  took_ms: number;
  items: InternalRetrievalItemResponse[];
}
