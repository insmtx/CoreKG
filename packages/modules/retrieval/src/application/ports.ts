import type { PassageSearchPort } from "@corekg/passage";
import type { RetrievalEvidenceRef } from "../domain/retrieval.js";

export interface RetrievalAclPort {
  filterSpaces(input: {
    subject: { orgId: number; type: "user" | "api_key"; id: number };
    spaceIds: number[];
  }): Promise<{
    allowedSpaceIds: number[];
    skippedSpaceIds: number[];
    deniedDocumentIds: number[];
  }>;
  canReadDocuments(input: {
    subject: { orgId: number; type: "user" | "api_key"; id: number };
    documents: Array<{ documentId: number; spaceId: number }>;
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

/** Stored QA answers are retrieved by question match, not by passage. */
export interface QaHit {
  publicId: string;
  spaceId: number;
  question: string;
  answer: string;
  createdAt: Date;
  score: number;
}

export interface QaSearchPort {
  search(input: {
    orgId: number;
    spaceIds: number[];
    query: string;
    limit: number;
  }): Promise<QaHit[]>;
}

export interface RetrievalServiceDeps {
  search: PassageSearchPort;
  qa: QaSearchPort;
  acl: RetrievalAclPort;
  embedder: QueryEmbedder;
  reranker: RerankPort;
  evidence: EvidenceLookupPort;
  now?: () => Date;
}
