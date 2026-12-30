import type { NamespacePluginGate } from "@corekg/framework";
import type {
  ElasticsearchKeywordPort,
  PassageSearchPort,
} from "@corekg/passage";
import type { GraphSearchHit, GraphSearchKind } from "@corekg/semantic";
import type { LexiconEntry, LexiconKind, SynonymGroup } from "../domain/lexicon.js";
import type {
  RetrievalContentBlock,
  RetrievalEvidenceRef,
  RetrievalInput,
  RetrievalOutput,
} from "../domain/retrieval.js";
import type { RetrievalConfig } from "../domain/retrieval-config.js";

export interface NewLexiconGroup {
  orgId: number;
  namespaceId: number;
  kind: LexiconKind;
  word: string;
  description: string;
  createdBy: number;
  children: string[];
}

export interface ListLexiconInput {
  orgId: number;
  namespaceId: number;
  kind: LexiconKind;
  word?: string;
  limit: number;
  offset: number;
}

export interface UpdateLexiconGroup {
  word: string;
  description: string;
  children: string[];
}

export interface LexiconRepository {
  list(input: ListLexiconInput): Promise<SynonymGroup[]>;
  count(orgId: number, namespaceId: number, kind: LexiconKind, word?: string): Promise<number>;
  findGroup(
    orgId: number,
    namespaceId: number,
    kind: LexiconKind,
    publicId: string,
  ): Promise<SynonymGroup | undefined>;
  create(input: NewLexiconGroup): Promise<SynonymGroup>;
  createMany(inputs: NewLexiconGroup[]): Promise<number>;
  update(
    orgId: number,
    namespaceId: number,
    kind: LexiconKind,
    id: number,
    patch: UpdateLexiconGroup,
  ): Promise<boolean>;
  remove(orgId: number, namespaceId: number, kind: LexiconKind, id: number): Promise<boolean>;
  allActive(orgId: number, namespaceId: number): Promise<LexiconEntry[]>;
}

export interface RetrievalAclPort {
  filterNamespaces(input: {
    subject: { orgId: number; type: "user" | "api_key"; id: number };
    namespaceId: number;
  }): Promise<{
    deniedDocumentIds: number[];
    departmentIds?: number[];
    companyId?: number;
  }>;
  canReadDocuments(input: {
    subject: { orgId: number; type: "user" | "api_key"; id: number };
    documents: Array<{ documentId: number; namespaceId: number }>;
  }): Promise<Set<number>>;
}

/** Resolves the primary embedding profile and embeds the query; null = no vector path. */
export interface QueryEmbedder {
  embed(input: {
    orgId: number;
    query: string;
  }): Promise<{ profileId: number; vector: number[] } | null>;
}

/** Null means no rerank profile is configured; throws mean the upstream failed. */
export interface RerankPort {
  rerank(input: {
    orgId: number;
    query: string;
    documents: string[];
  }): Promise<Array<{ index: number; score: number }> | null>;
}

export interface EvidenceLookupPort {
  byPassages(input: {
    orgId: number;
    passageIds: number[];
  }): Promise<Map<number, RetrievalEvidenceRef[]>>;
}

/** Rewrites a query through the namespace's synonyms and industry terms before search. */
export interface QueryExpansionPort {
  expand(input: { orgId: number; namespaceId: number; query: string }): Promise<string>;
}

/** Stored QA answers are retrieved by question match, not by passage. */
export interface QaHit {
  publicId: string;
  namespaceId: number;
  question: string;
  answer: string;
  createdAt: Date;
  score: number;
  sourceDocumentPublicId?: string | undefined;
  sourceSheetPublicId?: string | undefined;
  sourceRow?: number | undefined;
}

export interface GraphRetrieverInput {
  orgId: number;
  namespaceId: number;
  query: string;
  aclSubject: { type: "user" | "api_key"; id: number };
  kinds?: GraphSearchKind[] | undefined;
  limit: number;
}

export type GraphRetrieverResult =
  | { hits: GraphSearchHit[]; degraded: string[] }
  | { skipped: true }
  | { unavailable: true };

/** Graph recall is best-effort: implementations must never throw. */
export interface GraphRetrieverPort {
  search(input: GraphRetrieverInput): Promise<GraphRetrieverResult>;
}

export interface QaSearchPort {
  search(input: {
    orgId: number;
    namespaceIds: number[];
    query: string;
    limit: number;
  }): Promise<QaHit[]>;
}

/** Side-channel hook invoked after a query completes; must not fail retrieval. */
export interface RetrievalQueryEvent {
  input: RetrievalInput;
  output: RetrievalOutput;
}

export type RetrievalQueryHook = (event: RetrievalQueryEvent) => Promise<void> | void;

export interface RetrievalContentRequestItem {
  /** Caller-defined key, typically the passage id. */
  key: number;
  documentVersionPublicId: string;
  blockRefs: string[];
}

/** Resolves structured IR blocks for matched passages (tables, figures, text). */
export interface RetrievalAssetPort {
  resolve(input: {
    orgId: number;
    items: RetrievalContentRequestItem[];
  }): Promise<Map<number, RetrievalContentBlock[]>>;
}

export interface RetrievalServiceDeps {
  search: PassageSearchPort;
  /** Optional ES keyword retriever; per-namespace opt-in via `retriever.es`. */
  esSearch?: ElasticsearchKeywordPort;
  /** Optional graph retriever; gated by `semantic.graph`, failures degrade. */
  graph?: GraphRetrieverPort;
  qa: QaSearchPort;
  acl: RetrievalAclPort;
  embedder: QueryEmbedder;
  reranker: RerankPort;
  evidence: EvidenceLookupPort;
  /** Optional: without it queries reach the retrievers unchanged. */
  expand?: QueryExpansionPort;
  /** Gates lexicon expansion and QA retrieval per namespace; defaults to allow-all. */
  gate?: NamespacePluginGate;
  /** Retrieval tuning; omitted fields fall back to DEFAULT_RETRIEVAL_CONFIG. */
  config?: Partial<RetrievalConfig>;
  /** Optional post-query hook used for sensitive-access audit. */
  onQuery?: RetrievalQueryHook;
  /** Optional structured block resolver (tables/figures from stored IR). */
  assets?: RetrievalAssetPort;
  now?: () => Date;
}
