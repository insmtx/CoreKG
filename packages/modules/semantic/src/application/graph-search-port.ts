import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext } from "@corekg/permission";
import type { ReadAcl } from "./ports.js";

/** Stage 1 covers entity semantic search; other kinds/modes degrade (Task 3.3). */
export type GraphSearchKind = "entity" | "relation" | "fact" | "event";
export type GraphSearchMode = "keyword" | "semantic" | "hybrid";

export interface GraphSearchParams {
  query: string;
  kinds?: GraphSearchKind[];
  mode?: GraphSearchMode;
  limit: number;
  cursor?: string;
  asOf?: Date;
}

export interface GraphSearchHit {
  kind: GraphSearchKind;
  publicId: string;
  /** Cosine similarity in [-1, 1]; higher is closer. */
  score: number;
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
  targetType: "entity";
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
  embedding: number[];
  modelProfileId: Id;
  limit: number;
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
