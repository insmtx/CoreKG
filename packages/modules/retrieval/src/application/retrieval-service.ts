import {
  allowAllPluginGate,
  AppError,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { PassageHit, PassageSearchFilter } from "@corekg/passage";
import { estimateTokens } from "@corekg/passage";
import {
  type RetrievalDegradation,
  type RetrievalEvidenceRef,
  type RetrievalInput,
  type RetrievalItem,
  type RetrievalOutput,
} from "../domain/retrieval.js";
import { DEFAULT_TOP_K, RERANK_CANDIDATES, fuseRankings } from "../domain/rrf.js";
import type { QaHit, RetrievalServiceDeps } from "./ports.js";

const MAX_TOP_K = 100;
const MIN_CANDIDATES = 50;
const MAX_CANDIDATES = 200;

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export class RetrievalService {
  private readonly now: () => Date;
  private readonly gate: NamespacePluginGate;

  constructor(private readonly deps: RetrievalServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.gate = deps.gate ?? allowAllPluginGate;
  }

  async query(input: RetrievalInput): Promise<RetrievalOutput> {
    const started = this.now().getTime();
    const query = input.query.trim();
    if (query === "") {
      throw INVALID("query_required");
    }
    const namespaceIds = [...new Set(input.namespaceIds)];
    if (namespaceIds.length === 0) {
      throw INVALID("namespace_ids_required");
    }
    // Synonym/major-term rewriting is best effort; a lexicon failure must not break search.
    // Multi-namespace queries skip expansion so one namespace's lexicon never leaks into another.
    const searchQuery = await this.expand(
      input.orgId,
      namespaceIds.length === 1 ? namespaceIds[0] : undefined,
      query,
    );
    const topK = clamp(input.topK ?? DEFAULT_TOP_K, 1, MAX_TOP_K);
    const degraded = new Set<RetrievalDegradation>();
    if (input.mode !== undefined && input.mode !== "fast") {
      degraded.add("mode_fast_fallback");
    }

    const acl = await this.deps.acl.filterNamespaces({
      subject: { orgId: input.orgId, ...input.aclSubject },
      namespaceIds,
    });
    if (acl.skippedNamespaceIds.length > 0) {
      degraded.add("skipped_spaces");
    }
    if (acl.allowedNamespaceIds.length === 0) {
      return this.output(degraded, [], started);
    }

    const vectorStatus = await this.deps.search.vectorAvailable();
    let embedding: { profileId: number; vector: number[] } | null = null;
    if (vectorStatus.enabled) {
      try {
        embedding = await this.deps.embedder.embed({ orgId: input.orgId, query: searchQuery });
      } catch {
        embedding = null;
      }
      if (embedding === null) {
        degraded.add("vector_unavailable");
      }
    } else {
      degraded.add("vector_unavailable");
    }

    const filter: PassageSearchFilter = {
      orgId: input.orgId,
      namespaceIds: acl.allowedNamespaceIds,
      deniedDocumentIds: acl.deniedDocumentIds,
      subjectIds: [input.aclSubject.id],
      query: searchQuery,
      limit: clamp(topK * 4, MIN_CANDIDATES, MAX_CANDIDATES),
      profileId: embedding?.profileId ?? null,
    };

    const retrievers: Array<{ name: "keyword" | "vector"; run: () => Promise<PassageHit[]> }> = [
      { name: "keyword", run: () => this.deps.search.keyword(filter) },
    ];
    if (embedding !== null) {
      const vector = embedding.vector;
      retrievers.push({ name: "vector", run: () => this.deps.search.vector(filter, vector) });
    }

    // QA is additive: a failure there must not fail the passage retrievers.
    // Namespaces with document.qa disabled keep their QA rows read-only and skip them here.
    const qaNamespaceIds = await this.enabledNamespaces(
      acl.allowedNamespaceIds,
      "document.qa",
    );
    const qaHits =
      qaNamespaceIds.length === 0
        ? Promise.resolve({ ok: true as const, hits: [] as QaHit[] })
        : this.deps.qa
            .search({
              orgId: input.orgId,
              namespaceIds: qaNamespaceIds,
              query: searchQuery,
              limit: topK,
            })
            .then((hits) => ({ ok: true as const, hits }))
            .catch(() => ({ ok: false as const, hits: [] as QaHit[] }));

    const settled = await Promise.allSettled(retrievers.map((retriever) => retriever.run()));
    const hitsById = new Map<number, PassageHit>();
    const rankings: number[][] = [];
    let failures = 0;
    settled.forEach((result) => {
      if (result.status === "rejected") {
        failures += 1;
        return;
      }
      const hits = result.value;
      if (hits.length === 0) {
        return;
      }
      for (const hit of hits) {
        hitsById.set(hit.chunkId, hit);
      }
      rankings.push(hits.map((hit) => hit.chunkId));
    });
    const qa = await qaHits;
    if (!qa.ok) {
      degraded.add("qa_unavailable");
    }
    const qaItems = qa.hits.map(qaItemOf);
    if (failures === retrievers.length && qaItems.length === 0) {
      throw new AppError(
        "retrievers_unavailable",
        503,
        "all_retrievers_failed",
        { failures },
      );
    }
    if (failures > 0) {
      degraded.add("timeout_partial");
    }

    const passageItems =
      rankings.length === 0 ? [] : this.aggregate(fuseRankings(rankings), hitsById);
    let candidates = [...qaItems, ...passageItems];
    candidates = await this.dropUnreadableTruncated(candidates, input);
    if (candidates.length === 0) {
      return this.output(degraded, [], started);
    }

    const reranked = await this.rerank(input.orgId, searchQuery, candidates, degraded);
    const ordered = reranked.sort(compareItems).slice(0, topK);
    const evidence: Map<number, RetrievalEvidenceRef[]> =
      input.includeEvidence === false
        ? new Map()
        : await this.deps.evidence.byPassages({
            orgId: input.orgId,
            passageIds: ordered
              .filter((item) => item.passageId > 0)
              .map((item) => item.passageId),
          });

    const items: RetrievalItem[] = ordered.map((item) =>
      toPublicItem(item, evidence.get(item.passageId) ?? []),
    );
    return this.output(degraded, items, started);
  }

  private async expand(
    orgId: number,
    namespaceId: number | undefined,
    query: string,
  ): Promise<string> {
    if (this.deps.expand === undefined || namespaceId === undefined) {
      return query;
    }
    try {
      if (!(await this.gate.isEnabled(namespaceId, "retrieval.lexicon"))) {
        return query;
      }
      const expanded = (
        await this.deps.expand.expand({ orgId, namespaceId, query })
      ).trim();
      return expanded === "" ? query : expanded;
    } catch {
      return query;
    }
  }

  private async enabledNamespaces(
    namespaceIds: number[],
    pluginKey: string,
  ): Promise<number[]> {
    const enabled: number[] = [];
    for (const namespaceId of namespaceIds) {
      try {
        if (await this.gate.isEnabled(namespaceId, pluginKey)) {
          enabled.push(namespaceId);
        }
      } catch {
        // Fail closed per namespace: a gate failure must not re-enable the feature.
      }
    }
    return enabled;
  }

  private aggregate(
    fused: ReturnType<typeof fuseRankings>,
    hitsById: Map<number, PassageHit>,
  ): RankedItem[] {
    const seen = new Set<number>();
    const items: RankedItem[] = [];
    for (const rank of fused) {
      const hit = hitsById.get(rank.chunkId);
      if (hit === undefined || seen.has(hit.passageId)) {
        continue;
      }
      seen.add(hit.passageId);
      items.push(itemOf(hit, rank.score));
    }
    return items;
  }

  /** Only `acl_truncated` candidates need the per-document fallback; fail closed. */
  private async dropUnreadableTruncated(
    items: RankedItem[],
    input: RetrievalInput,
  ): Promise<RankedItem[]> {
    const truncated = items.filter((item) => item.truncated);
    if (truncated.length === 0) {
      return items;
    }
    let readable = new Set<number>();
    try {
      readable = await this.deps.acl.canReadDocuments({
        subject: { orgId: input.orgId, ...input.aclSubject },
        documents: truncated.map((item) => ({
          documentId: item.documentId,
          namespaceId: item.namespaceId,
        })),
      });
    } catch {
      readable = new Set();
    }
    return items.filter((item) => !item.truncated || readable.has(item.documentId));
  }

  private async rerank(
    orgId: number,
    query: string,
    items: RankedItem[],
    degraded: Set<RetrievalDegradation>,
  ): Promise<RankedItem[]> {
    const pool = items.slice(0, RERANK_CANDIDATES);
    const tail = items.slice(RERANK_CANDIDATES);
    let results: Array<{ index: number; score: number }> | null = null;
    try {
      results = await this.deps.reranker.rerank({
        orgId,
        query,
        documents: pool.map((item) => item.content),
      });
    } catch {
      results = null;
    }
    if (results === null) {
      degraded.add("rerank_unavailable");
      return items;
    }
    const scores = new Map<number, number>();
    for (const result of results) {
      if (result.index >= 0 && result.index < pool.length) {
        scores.set(result.index, result.score);
      }
    }
    const reranked = pool.map((item, index) => {
      const score = scores.get(index) ?? null;
      return {
        ...item,
        rerank: score,
        scores: { ...item.scores, rerank: score, final: score ?? item.scores.recall },
      };
    });
    return [...reranked, ...tail];
  }

  private output(
    degraded: Set<RetrievalDegradation>,
    items: RetrievalItem[],
    started: number,
  ): RetrievalOutput {
    return {
      mode: "fast",
      degraded: [...degraded],
      tookMs: this.now().getTime() - started,
      items,
    };
  }
}

/** Internal item adds the transient truncation flag used by the ACL fallback. */
interface RankedItem extends RetrievalItem {
  truncated: boolean;
  rerank: number | null;
}

function qaItemOf(hit: QaHit): RankedItem {
  return {
    // QA rows are not passages; zero ids keep them out of passage lookups.
    passageId: 0,
    passagePublicId: hit.publicId,
    documentId: 0,
    documentPublicId: hit.publicId,
    documentVersionId: 0,
    documentVersionPublicId: "",
    namespaceId: hit.namespaceId,
    content: hit.answer,
    contentType: "qa",
    createdAt: hit.createdAt,
    tokenCount: estimateTokens(hit.answer),
    pageStart: null,
    pageEnd: null,
    // A stored answer is an exact question match; rank it ahead of passages.
    scores: { recall: 1 + hit.score, rerank: null, final: 1 + hit.score },
    evidence: [],
    truncated: false,
    rerank: null,
  };
}

function itemOf(hit: PassageHit, recall: number): RankedItem {
  return {
    passageId: hit.passageId,
    passagePublicId: hit.passagePublicId,
    documentId: hit.documentId,
    documentPublicId: hit.documentPublicId,
    documentVersionId: hit.documentVersionId,
    documentVersionPublicId: hit.documentVersionPublicId,
    namespaceId: hit.namespaceId,
    content: hit.content,
    contentType: hit.contentType,
    ...(hit.createdAt === undefined ? {} : { createdAt: hit.createdAt }),
    ...(hit.tokenCount === undefined ? {} : { tokenCount: hit.tokenCount }),
    pageStart: hit.pageStart,
    pageEnd: hit.pageEnd,
    scores: { recall, rerank: null, final: recall },
    evidence: [],
    truncated: hit.aclTruncated,
    rerank: null,
  };
}

function toPublicItem(item: RankedItem, evidence: RetrievalEvidenceRef[]): RetrievalItem {
  const {
    passageId,
    passagePublicId,
    documentId,
    documentPublicId,
    documentVersionId,
    documentVersionPublicId,
    namespaceId,
    content,
    contentType,
    createdAt,
    tokenCount,
    pageStart,
    pageEnd,
    scores,
  } = item;
  return {
    passageId,
    passagePublicId,
    documentId,
    documentPublicId,
    documentVersionId,
    documentVersionPublicId,
    namespaceId,
    content,
    contentType,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(tokenCount === undefined ? {} : { tokenCount }),
    pageStart,
    pageEnd,
    scores,
    evidence,
  };
}

function compareItems(a: RankedItem, b: RankedItem): number {
  if (a.rerank !== null && b.rerank !== null) {
    if (a.rerank !== b.rerank) {
      return b.rerank - a.rerank;
    }
  } else if (a.rerank !== null) {
    return -1;
  } else if (b.rerank !== null) {
    return 1;
  }
  if (a.scores.recall !== b.scores.recall) {
    return b.scores.recall - a.scores.recall;
  }
  return a.passageId - b.passageId;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
