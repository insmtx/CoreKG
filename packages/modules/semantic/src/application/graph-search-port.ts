import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext } from "@corekg/permission";
import type { ReadAcl } from "./ports.js";

/** Task 3.3: all four graph kinds, keyword/semantic/hybrid modes. */
export type GraphSearchKind = "entity" | "relation" | "fact" | "event";
export type GraphSearchMode = "keyword" | "semantic" | "hybrid";

export const GRAPH_SEARCH_KINDS: readonly GraphSearchKind[] = ["entity", "relation", "fact", "event"];

export interface GraphSearchParams {
  query: string;
  kinds?: GraphSearchKind[] | undefined;
  /** Defaults to keyword: authoritative SQL, no embedding dependency. */
  mode?: GraphSearchMode | undefined;
  limit: number;
  cursor?: string | undefined;
  asOf?: Date | undefined;
}

/** Evidence attached to a hit; ACL-filtered independently of the target. */
export interface GraphSearchEvidence {
  publicId: string;
  type: string;
  page: number | null;
  blockId: string | null;
  /** Clipped to 500 chars at the boundary. */
  content: string;
}

export interface GraphSearchHit {
  kind: GraphSearchKind;
  publicId: string;
  title: string;
  content: string;
  /** Keyword: trigram similarity 0..1; semantic: cosine; hybrid: fused RRF. */
  score: number;
  evidence: GraphSearchEvidence[];
}

export interface GraphSearchResult {
  hits: GraphSearchHit[];
  nextCursor: string | null;
  /** Recorded degradations instead of silent fallbacks (design §6.4). */
  degraded: string[];
}

export interface GraphSearchPort {
  search(params: GraphSearchParams, auth: AuthorizedGraphReadContext): Promise<GraphSearchResult>;
}

export interface GraphVectorTarget {
  orgId: Id;
  namespaceId: Id;
  targetType: GraphSearchKind;
  targetId: Id;
}

export interface GraphVectorUpsert extends GraphVectorTarget {
  targetPublicId: string;
  targetVersion: number;
  contentHash: string;
  modelProfileId: Id;
  embedding: number[];
}

export interface GraphVectorHit {
  targetId: Id;
  targetPublicId: string;
  targetVersion: number;
  contentHash: string;
  score: number;
}

export interface GraphVectorNeighborQuery extends ReadAcl {
  orgId: Id;
  namespaceId: Id;
  targetType: GraphSearchKind;
  embedding: number[];
  modelProfileId: Id;
  limit: number;
  asOf?: Date;
}

/**
 * Derived vector projection store. Upserts are monotonic in target_version
 * (equal versions refresh alias-only content changes); reads never trust a
 * vector without re-verifying the authoritative version and content hash.
 */
export interface GraphSearchVectorStore {
  /** False without pgvector/the table: jobs no-op, search degrades. */
  available(): Promise<boolean>;
  upsert(input: GraphVectorUpsert): Promise<void>;
  /** Deprecate/merge: keep the row for audit but exclude it from reads. */
  invalidate(target: GraphVectorTarget): Promise<void>;
  /** Hard delete: the projection must not outlive its target. */
  remove(target: GraphVectorTarget): Promise<void>;
  /** Cosine neighbors with live-target and ACL filters pushed into SQL. */
  nearest(query: GraphVectorNeighborQuery): Promise<GraphVectorHit[]>;
  /**
   * Resolution layer-4 lookup: the active vector only when it matches the
   * authoritative entity version AND content hash (aliases included).
   */
  vector(entityId: Id): Promise<number[] | undefined>;
}

export interface GraphKeywordQuery extends ReadAcl {
  orgId: Id;
  namespaceId: Id;
  query: string;
  kinds: GraphSearchKind[];
  limit: number;
  offset: number;
  asOf?: Date | undefined;
}

export interface GraphKeywordHit {
  kind: GraphSearchKind;
  targetId: Id;
  publicId: string;
  /** Best trigram similarity across the kind's keyword columns, 0..1. */
  score: number;
}

export interface GraphEvidenceRow {
  publicId: string;
  type: string;
  page: number | null;
  blockId: string | null;
  content: string;
  targetType: GraphSearchKind;
  targetPublicId: string;
}

export interface GraphScanTarget {
  id: Id;
}

export interface GraphVectorRow {
  targetId: Id;
  targetVersion: number;
  contentHash: string;
  modelProfileId: Id;
  status: string;
}

/**
 * Read/verify surface over the authoritative tables plus the vector
 * projection. Keyword and evidence ACL filters are pushed into SQL before
 * sort/limit; scans are keyset unions of live ids and projection ids.
 */
export interface GraphSearchRepository extends GraphSearchVectorStore {
  keyword(query: GraphKeywordQuery): Promise<GraphKeywordHit[]>;
  evidenceForTargets(input: {
    orgId: Id;
    namespaceId: Id;
    targets: Array<{ type: GraphSearchKind; id: Id }>;
  } & ReadAcl): Promise<GraphEvidenceRow[]>;
  /** Keyset union of live authoritative ids and vector-row ids for one kind. */
  scanTargets(input: {
    orgId: Id;
    namespaceId: Id;
    kind: GraphSearchKind;
    afterId: Id;
    limit: number;
  }): Promise<GraphScanTarget[]>;
  /** Projection rows (any profile, any status) for verify/rebuild checks. */
  vectorRowsFor(input: {
    orgId: Id;
    namespaceId: Id;
    kind: GraphSearchKind;
    targetIds: Id[];
  }): Promise<GraphVectorRow[]>;
  /** Distinct (org, namespace) scopes holding graph rows; global verify only. */
  listScopes(): Promise<Array<{ orgId: Id; namespaceId: Id }>>;
}
