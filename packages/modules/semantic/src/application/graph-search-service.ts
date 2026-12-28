import { AppError } from "@corekg/framework";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import {
  GRAPH_SEARCH_KINDS,
  type GraphSearchHit,
  type GraphSearchKind,
  type GraphSearchParams,
  type GraphSearchPort,
  type GraphSearchRepository,
  type GraphSearchResult,
} from "./graph-search-port.js";
import type { GraphIndexEmbeddingSource } from "./graph-index-service.js";
import { loadTargetSnapshot, type GraphTargetRepositories, type GraphTargetSnapshot } from "./graph-index-targets.js";

const RRF_K = 60;
const SEMANTIC_WEIGHT = 0.7;
const KEYWORD_WEIGHT = 0.3;
/** Semantic/hybrid rank in memory; bounded so a deep cursor cannot scan unboundedly. */
const MAX_RANKED = 1000;
const EVIDENCE_PER_HIT = 5;
const EVIDENCE_CONTENT_CHARS = 500;
const KIND_ORDER: Record<GraphSearchKind, number> = { entity: 0, relation: 1, fact: 2, event: 3 };

interface RankedTarget {
  kind: GraphSearchKind;
  targetId: number;
  publicId: string;
  score: number;
  snapshot?: GraphTargetSnapshot | undefined;
}

const keyOf = (kind: GraphSearchKind, publicId: string): string => `${kind}:${publicId}`;

function clampLimit(limit: number): number {
  // Non-finite limits (NaN/Infinity from bad callers) fall back to the default
  // instead of reaching SQL.
  if (!Number.isFinite(limit)) return 20;
  return Math.min(Math.max(limit, 1), 200);
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o?: unknown };
    if (typeof parsed.o === "number" && Number.isInteger(parsed.o) && parsed.o >= 0) return parsed.o;
  } catch {
    // fall through to the shared invalid-cursor error
  }
  throw new AppError("invalid_argument", 400, "invalid_cursor");
}

const byRank = (a: RankedTarget, b: RankedTarget): number =>
  b.score - a.score || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.publicId < b.publicId ? -1 : a.publicId > b.publicId ? 1 : 0);

/**
 * Full graph search (task 3.3): keyword reads authoritative SQL, semantic
 * reads the verified vector projection, hybrid fuses both with weighted RRF.
 * ACL and live filters are pushed into SQL before sort/limit/cursor; semantic
 * hits re-verify version/hash/live/as_of and drop stale projections explicitly.
 */
export class GraphSearchService implements GraphSearchPort {
  constructor(
    private readonly deps: {
      authority: GraphReadContextAuthority;
      repos: GraphTargetRepositories;
      vectors: GraphSearchRepository;
      embeddings: GraphIndexEmbeddingSource;
    },
  ) {}

  async search(params: GraphSearchParams, auth: AuthorizedGraphReadContext): Promise<GraphSearchResult> {
    const readFilter = this.deps.authority.verify(auth, {
      orgId: auth?.orgId ?? 0,
      namespaceId: auth?.namespaceId ?? 0,
    });
    const query = params.query.trim();
    if (query === "") throw new AppError("invalid_argument", 400, "query is required");
    const kinds = params.kinds ?? [...GRAPH_SEARCH_KINDS];
    if (kinds.length === 0) throw new AppError("invalid_argument", 400, "kinds must not be empty");
    const mode = params.mode ?? "keyword";
    const limit = clampLimit(params.limit);
    const offset = decodeCursor(params.cursor);
    const acl = { readFilter, caller: auth.caller };
    const scope = { orgId: auth.orgId, namespaceId: auth.namespaceId };
    const degraded: string[] = [];

    if (mode === "keyword") {
      const rows = await this.deps.vectors.keyword({
        ...acl, ...scope, query, kinds, limit: limit + 1, offset, asOf: params.asOf,
      });
      const page = rows.slice(0, limit).map((row) => ({
        kind: row.kind, targetId: row.targetId, publicId: row.publicId, score: row.score,
      }));
      const hits = await this.materialize(scope, page, acl);
      return {
        hits,
        nextCursor: rows.length > limit ? encodeCursor(offset + limit) : null,
        degraded,
      };
    }

    const semantic = await this.semanticRank(scope, acl, query, kinds, Math.min(limit + offset + 1, MAX_RANKED), params.asOf);
    degraded.push(...semantic.degraded);

    let ranked: RankedTarget[];
    if (mode === "semantic") {
      ranked = semantic.ranked;
    } else {
      const keywordRows = await this.deps.vectors.keyword({
        ...acl, ...scope, query, kinds, limit: Math.min(limit + offset + 1, MAX_RANKED), offset: 0, asOf: params.asOf,
      });
      ranked = this.fuse(semantic.ranked, keywordRows.map((row) => ({
        kind: row.kind, targetId: row.targetId, publicId: row.publicId, score: row.score,
      })));
    }
    const page = ranked.slice(offset, offset + limit);
    const hits = await this.materialize(scope, page, acl);
    return {
      hits,
      nextCursor: ranked.length > offset + limit ? encodeCursor(offset + limit) : null,
      degraded,
    };
  }

  /** Weighted RRF over semantic + keyword rankings; stable kind/publicId tie-break. */
  private fuse(semantic: RankedTarget[], keyword: RankedTarget[]): RankedTarget[] {
    const fused = new Map<string, RankedTarget>();
    const add = (list: RankedTarget[], weight: number) => {
      list.forEach((entry, index) => {
        const key = keyOf(entry.kind, entry.publicId);
        const contribution = weight / (RRF_K + index + 1);
        const existing = fused.get(key);
        if (existing === undefined) {
          fused.set(key, { ...entry, score: contribution });
        } else {
          existing.score += contribution;
          existing.snapshot ??= entry.snapshot;
        }
      });
    };
    add(semantic, SEMANTIC_WEIGHT);
    add(keyword, KEYWORD_WEIGHT);
    return [...fused.values()].sort(byRank);
  }

  private async semanticRank(
    scope: { orgId: number; namespaceId: number },
    acl: { readFilter: ReturnType<GraphReadContextAuthority["verify"]>; caller: AuthorizedGraphReadContext["caller"] },
    query: string,
    kinds: GraphSearchKind[],
    fetch: number,
    asOf: Date | undefined,
  ): Promise<{ ranked: RankedTarget[]; degraded: string[] }> {
    if (!(await this.deps.vectors.available())) return { ranked: [], degraded: ["vector_unavailable"] };
    const profile = await this.deps.embeddings.primaryProfile(scope.orgId, "embedding");
    if (profile === undefined) return { ranked: [], degraded: ["embedding_unavailable"] };
    let embedding: number[];
    try {
      const result = await this.deps.embeddings.embed({ orgId: scope.orgId, profileId: profile.id, texts: [query] });
      const vector = result.vectors[0];
      if (vector === null || vector === undefined || result.failedIndices.includes(0)) {
        return { ranked: [], degraded: ["embedding_failed"] };
      }
      embedding = vector;
    } catch {
      return { ranked: [], degraded: ["embedding_failed"] };
    }
    const ranked: RankedTarget[] = [];
    let stale = false;
    for (const kind of kinds) {
      const neighbors = await this.deps.vectors.nearest({
        ...acl, ...scope, targetType: kind, embedding, modelProfileId: profile.id, limit: fetch,
      });
      for (const neighbor of neighbors) {
        const snapshot = await loadTargetSnapshot(this.deps.repos, scope.orgId, scope.namespaceId, kind, neighbor.targetId);
        if (
          snapshot === undefined ||
          !snapshot.live ||
          snapshot.version !== neighbor.targetVersion ||
          snapshot.hash !== neighbor.contentHash ||
          (asOf !== undefined && (snapshot.from > asOf || (snapshot.to !== null && asOf >= snapshot.to)))
        ) {
          // shortcut: stale hits are dropped, not reconstructed from historical
          // content; upgrade when revision-aware vector projections land.
          stale = true;
          continue;
        }
        ranked.push({
          kind, targetId: neighbor.targetId, publicId: neighbor.targetPublicId,
          score: neighbor.score, snapshot,
        });
      }
    }
    ranked.sort(byRank);
    return { ranked: ranked.slice(0, fetch), degraded: stale ? ["index_stale_fallback"] : [] };
  }

  /** Materialize title/content/evidence for one page; evidence ACL is independent. */
  private async materialize(
    scope: { orgId: number; namespaceId: number },
    page: RankedTarget[],
    acl: { readFilter: ReturnType<GraphReadContextAuthority["verify"]>; caller: AuthorizedGraphReadContext["caller"] },
  ): Promise<GraphSearchHit[]> {
    const hits: GraphSearchHit[] = [];
    for (const entry of page) {
      const snapshot = entry.snapshot ??
        (await loadTargetSnapshot(this.deps.repos, scope.orgId, scope.namespaceId, entry.kind, entry.targetId));
      if (snapshot === undefined || !snapshot.live) continue;
      hits.push({
        kind: entry.kind,
        publicId: entry.publicId,
        title: snapshot.title,
        content: snapshot.content,
        score: entry.score,
        evidence: [],
      });
    }
    if (hits.length === 0) return hits;
    const evidence = await this.deps.vectors.evidenceForTargets({
      ...acl, ...scope,
      targets: page.map((entry) => ({ type: entry.kind, id: entry.targetId })),
    });
    const byTarget = new Map<string, GraphSearchHit["evidence"]>();
    for (const row of evidence) {
      const key = keyOf(row.targetType, row.targetPublicId);
      const list = byTarget.get(key) ?? [];
      if (list.length >= EVIDENCE_PER_HIT) continue;
      list.push({
        publicId: row.publicId,
        type: row.type,
        page: row.page,
        blockId: row.blockId,
        content: row.content.slice(0, EVIDENCE_CONTENT_CHARS),
      });
      byTarget.set(key, list);
    }
    for (const hit of hits) hit.evidence = byTarget.get(keyOf(hit.kind, hit.publicId)) ?? [];
    return hits;
  }
}
