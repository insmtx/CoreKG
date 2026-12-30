import type { GraphSearchKind } from "@corekg/semantic";

export type RetrievalMode = "semantic" | "exact" | "fast" | "adaptive" | "agentic";
export type EffectiveRetrievalMode = "semantic" | "exact";

/** Knowledge kinds a caller may request; absent = documents plus all graph kinds. */
export type RetrievalKnowledgeType = "document" | GraphSearchKind;

export type RetrievalDegradation =
  | "rerank_unavailable"
  | "vector_unavailable"
  | "es_unavailable"
  | "timeout_partial"
  | "all_retrievers_failed"
  | "mode_fast_fallback"
  | "qa_unavailable"
  | "graph_unavailable"
  | "index_stale_fallback";

export interface RetrievalInput {
  orgId: number;
  namespaceId: number;
  query: string;
  mode?: RetrievalMode | undefined;
  topK?: number | undefined;
  includeEvidence?: boolean | undefined;
  knowledgeTypes?: RetrievalKnowledgeType[] | undefined;
  aclSubject: { type: "user" | "api_key"; id: number };
  /** Original question without template/expansion keywords, used for explicit scope detection. */
  scopeQuery?: string | undefined;
}

export interface RetrievalEvidenceRef {
  publicId: string;
  type: string;
  page: number | null;
  blockId: string;
}

export interface RetrievalTableBlock {
  header_rows: number;
  cells: string[][];
}

export interface RetrievalFigureBlock {
  caption: string;
  image_url: string | null;
}

export interface RetrievalContentBlock {
  block_id: string;
  type: string;
  page: number | null;
  bbox: [number, number, number, number] | null;
  text?: string;
  table?: RetrievalTableBlock;
  figure?: RetrievalFigureBlock;
}

interface RetrievalItemBase {
  namespaceId: number;
  content: string;
  /** Creation time; absent on non-search items. */
  createdAt?: Date | undefined;
  /** Token count recorded at indexing time. */
  tokenCount?: number | undefined;
  scores: {
    recall: number;
    rerank: number | null;
    final: number;
  };
}

export interface PassageRetrievalItem extends RetrievalItemBase {
  kind: "passage";
  passageId: number;
  passagePublicId: string;
  documentId: number;
  documentPublicId: string;
  documentVersionId: number;
  documentVersionPublicId: string;
  contentType: string;
  headingPath: string[];
  pageStart: number | null;
  pageEnd: number | null;
  evidence: RetrievalEvidenceRef[];
  /** Structured source blocks (table/figure/text) resolved from the version IR. */
  contentBlocks?: RetrievalContentBlock[] | undefined;
}

export interface QaRetrievalItem extends RetrievalItemBase {
  kind: "qa";
  qaPublicId: string;
  question: string;
  sourceDocumentPublicId?: string | undefined;
  sourceSheetPublicId?: string | undefined;
  sourceRow?: number | undefined;
}

/** Graph knowledge hit; evidence carries anchors only, never raw content. */
export interface GraphRetrievalItem extends RetrievalItemBase {
  kind: GraphSearchKind;
  publicId: string;
  title: string;
  evidence: RetrievalEvidenceRef[];
}

export type RetrievalItem = PassageRetrievalItem | QaRetrievalItem | GraphRetrievalItem;

export interface RetrievalOutput {
  mode: EffectiveRetrievalMode;
  degraded: RetrievalDegradation[];
  tookMs: number;
  items: RetrievalItem[];
}
