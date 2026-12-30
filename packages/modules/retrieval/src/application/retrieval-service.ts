import {
  allowAllPluginGate,
  AppError,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { PassageHit, PassageSearchFilter } from "@corekg/passage";
import { estimateTokens } from "@corekg/passage";
import type { GraphSearchHit, GraphSearchKind } from "@corekg/semantic";
import {
  type EffectiveRetrievalMode,
  type RetrievalContentBlock,
  type RetrievalDegradation,
  type RetrievalEvidenceRef,
  type RetrievalInput,
  type RetrievalItem,
  type RetrievalMode,
  type RetrievalOutput,
} from "../domain/retrieval.js";
import {
  DEFAULT_RETRIEVAL_CONFIG,
  type RetrievalConfig,
} from "../domain/retrieval-config.js";
import { DEFAULT_TOP_K, fuseRankings } from "../domain/rrf.js";
import { mergeIntentWeights } from "../domain/intent-weights.js";
import { classifyIntent } from "./intent-weights.js";
import type { QaHit, RetrievalServiceDeps } from "./ports.js";

const MAX_TOP_K = 100;
/** Rerank models have a bounded context window; long passages are clipped per document. */
const RERANK_DOCUMENT_MAX_CHARS = 2000;
const GRAPH_KINDS: readonly GraphSearchKind[] = ["entity", "relation", "fact", "event"];
const GRAPH_KIND_ORDER: Record<GraphSearchKind, number> = {
  entity: 0,
  relation: 1,
  fact: 2,
  event: 3,
};

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export class RetrievalService {
  private readonly now: () => Date;
  private readonly gate: NamespacePluginGate;
  private readonly config: RetrievalConfig;

  constructor(private readonly deps: RetrievalServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.gate = deps.gate ?? allowAllPluginGate;
    this.config = {
      ...DEFAULT_RETRIEVAL_CONFIG,
      ...deps.config,
      intentWeights: mergeIntentWeights(
        DEFAULT_RETRIEVAL_CONFIG.intentWeights,
        deps.config?.intentWeights,
      ),
    };
  }

  private resolveMode(
    requested: RetrievalMode | undefined,
    degraded: Set<RetrievalDegradation>,
  ): EffectiveRetrievalMode {
    if (requested === "exact") return "exact";
    if (requested === "semantic" || requested === "fast") return "semantic";
    if (requested === "adaptive" || requested === "agentic") {
      degraded.add("mode_fast_fallback");
      return this.config.defaultMode;
    }
    return this.config.defaultMode;
  }

  async query(input: RetrievalInput): Promise<RetrievalOutput> {
    const started = this.now().getTime();
    const query = input.query.trim();
    if (query === "") {
      throw INVALID("query_required");
    }
    if (!Number.isInteger(input.namespaceId) || input.namespaceId <= 0) {
      throw INVALID("namespace_id_required");
    }
    // Synonym/major-term rewriting is best effort; a lexicon failure must not break search.
    const searchQuery = await this.expand(input.orgId, input.namespaceId, query);
    const topK = clamp(input.topK ?? DEFAULT_TOP_K, 1, MAX_TOP_K);
    const scopeQuery = input.scopeQuery?.trim() || query;
    const degraded = new Set<RetrievalDegradation>();
    const mode = this.resolveMode(input.mode, degraded);
    const asksToc = /目录|大纲|章节列表|contents|table of contents/i.test(query);
    const intentWeights = this.config.intentWeights[classifyIntent(query)];
    const vectorWeight =
      (mode === "exact" ? this.config.rrfKeywordWeight : this.config.rrfSemanticWeight) *
      intentWeights.docSemantic;
    const keywordWeight =
      (mode === "exact" ? this.config.rrfSemanticWeight : this.config.rrfKeywordWeight) *
      intentWeights.docKeyword;

    const knowledgeTypes = input.knowledgeTypes;
    const wantDocuments = knowledgeTypes === undefined || knowledgeTypes.includes("document");
    const graphKinds: GraphSearchKind[] =
      knowledgeTypes === undefined
        ? [...GRAPH_KINDS]
        : knowledgeTypes.filter((kind): kind is GraphSearchKind => kind !== "document");

    const acl = await this.deps.acl.filterNamespaces({
      subject: { orgId: input.orgId, ...input.aclSubject },
      namespaceId: input.namespaceId,
    });
    const allowedNamespaceIds = [input.namespaceId];

    // Graph recall runs alongside the document retrievers and never fails the query.
    // The raw query goes to the graph: trigram substring matching works best with
    // the user's own words, while lexicon expansion targets passage tokenization.
    const graphPromise =
      this.deps.graph !== undefined && graphKinds.length > 0
        ? this.deps.graph
            .search({
              orgId: input.orgId,
              namespaceId: input.namespaceId,
              query,
              aclSubject: input.aclSubject,
              kinds: graphKinds,
              limit: Math.max(topK, this.config.rerankCandidates),
            })
            .catch(() => ({ unavailable: true as const }))
        : null;

    const retrievers: Array<{
      name: "keyword" | "es_keyword" | "vector";
      weight: number;
      run: () => Promise<PassageHit[]>;
    }> = [];
    let embedding: { profileId: number; vector: number[] } | null = null;
    let qaHits: Promise<{ ok: true; hits: QaHit[] } | { ok: false; hits: QaHit[] }> =
      Promise.resolve({ ok: true, hits: [] });
    if (wantDocuments) {
      const vectorStatus = await this.deps.search.vectorAvailable();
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
        namespaceIds: allowedNamespaceIds,
        deniedDocumentIds: acl.deniedDocumentIds,
        subjectIds: [input.aclSubject.id],
        departmentIds: acl.departmentIds ?? [],
        query: searchQuery,
        limit: Math.max(
          this.config.candidateLimit,
          topK,
          partNumbersOf(scopeQuery).length > 0 ? 100 : 0,
        ),
        minSimilarity: this.config.vectorSimilarityThreshold,
        profileId: embedding?.profileId ?? null,
      };

      const esSearch = this.deps.esSearch;
      const esNamespaces =
        esSearch === undefined
          ? []
          : await this.enabledNamespaces(allowedNamespaceIds, "retriever.es");
      if (esSearch !== undefined && esNamespaces.length > 0) {
        retrievers.push({
          name: "es_keyword",
          weight: keywordWeight,
          run: async () => {
            try {
              return await esSearch.keyword({ ...filter, namespaceIds: esNamespaces });
            } catch {
              degraded.add("es_unavailable");
              return this.deps.search.keyword({ ...filter, namespaceIds: esNamespaces });
            }
          },
        });
      }
      const pgNamespaces = allowedNamespaceIds.filter(
        (namespaceId) => !esNamespaces.includes(namespaceId),
      );
      if (pgNamespaces.length > 0 || retrievers.length === 0) {
        const pgKeywordNamespaces =
          pgNamespaces.length > 0 ? pgNamespaces : allowedNamespaceIds;
        retrievers.push({
          name: "keyword",
          weight: keywordWeight,
          run: () => this.deps.search.keyword({ ...filter, namespaceIds: pgKeywordNamespaces }),
        });
      }
      if (embedding !== null) {
        const vector = embedding.vector;
        retrievers.push({
          name: "vector",
          weight: vectorWeight,
          run: () => this.deps.search.vector(filter, vector),
        });
      }

      // QA is additive: a failure there must not fail the passage retrievers.
      // Namespaces with document.qa disabled keep their QA rows read-only and skip them here.
      const qaNamespaceIds = await this.enabledNamespaces(
        allowedNamespaceIds,
        "document.qa",
      );
      qaHits =
        qaNamespaceIds.length === 0
          ? Promise.resolve({ ok: true as const, hits: [] as QaHit[] })
          : this.deps.qa
              .search({
                orgId: input.orgId,
                namespaceIds: qaNamespaceIds,
                // QA pairs are indexed by their stored question text; use the
                // raw question (scopeQuery) instead of template-expanded query.
                query: scopeQuery,
                limit: topK,
              })
              .then((hits) => ({ ok: true as const, hits }))
              .catch(() => ({ ok: false as const, hits: [] as QaHit[] }));
    }

    const settled = await Promise.allSettled(retrievers.map((retriever) => retriever.run()));
    const hitsByPassageId = new Map<number, PassageHit>();
    const rankings: string[][] = [];
    const weights: number[] = [];
    let failures = 0;
    settled.forEach((result, index) => {
      if (result.status === "rejected") {
        failures += 1;
        return;
      }
      const retriever = retrievers[index];
      const seenPassages = new Set<number>();
      const passageHits: PassageHit[] = [];
      for (const hit of result.value) {
        if (seenPassages.has(hit.passageId)) continue;
        seenPassages.add(hit.passageId);
        passageHits.push(hit);
        if (!hitsByPassageId.has(hit.passageId)) {
          hitsByPassageId.set(hit.passageId, hit);
        }
      }
      if (passageHits.length === 0 || retriever === undefined) {
        return;
      }
      rankings.push(passageHits.map((hit) => String(hit.passageId)));
      weights.push(retriever.weight);
    });

    // Each graph kind is its own ranking list so intent weights apply per kind
    // and rank-1 hits of different kinds fuse to equal scores (kind order breaks ties).
    const graphResult = graphPromise === null ? null : await graphPromise;
    const graphHitsByKey = new Map<string, GraphSearchHit>();
    if (graphResult !== null) {
      if ("skipped" in graphResult || "unavailable" in graphResult) {
        degraded.add("graph_unavailable");
      } else {
        for (const kind of GRAPH_KINDS) {
          const keys: string[] = [];
          for (const hit of graphResult.hits) {
            if (hit.kind !== kind) continue;
            const key = `g:${hit.kind}:${hit.publicId}`;
            if (graphHitsByKey.has(key)) continue;
            graphHitsByKey.set(key, hit);
            keys.push(key);
          }
          if (keys.length === 0) continue;
          rankings.push(keys);
          weights.push(this.config.rrfGraphWeight * intentWeights[kind]);
        }
        for (const name of graphResult.degraded) {
          if (name === "index_stale_fallback") {
            degraded.add("index_stale_fallback");
          } else if (
            name === "vector_unavailable" ||
            name === "embedding_unavailable" ||
            name === "embedding_failed"
          ) {
            degraded.add("vector_unavailable");
          }
        }
      }
    }

    const qa = await qaHits;
    if (!qa.ok) {
      degraded.add("qa_unavailable");
    }
    const qaItems = qa.hits.map(qaItemOf);
    if (
      retrievers.length > 0 &&
      failures === retrievers.length &&
      qaItems.length === 0 &&
      graphHitsByKey.size === 0
    ) {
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

    const fused =
      rankings.length === 0
        ? []
        : fuseRankings(rankings, { k: this.config.rrfK, weights });
    const passageItems: RankedItem[] = [];
    const graphItems: RankedItem[] = [];
    for (const rank of fused) {
      if (rank.id.startsWith("g:")) {
        const hit = graphHitsByKey.get(rank.id);
        if (hit !== undefined) {
          graphItems.push(graphItemOf(hit, rank.score, input.namespaceId));
        }
      } else {
        const hit = hitsByPassageId.get(Number(rank.id));
        if (hit !== undefined) {
          passageItems.push(itemOf(hit, rank.score, query, asksToc));
        }
      }
    }
    const scopedPassages = applyQueryScope(passageItems, scopeQuery);
    let candidates = [...qaItems, ...scopedPassages, ...graphItems];
    candidates = await this.dropUnreadableTruncated(candidates, input);
    if (candidates.length === 0) {
      return this.finish(input, this.output(mode, degraded, [], started));
    }

    const reranked = await this.rerank(input.orgId, searchQuery, candidates, degraded);
    const ordered = reranked.sort(compareItems).slice(0, topK);
    const evidence: Map<number, RetrievalEvidenceRef[]> =
      input.includeEvidence === false
        ? new Map()
        : await this.deps.evidence.byPassages({
            orgId: input.orgId,
            passageIds: ordered.flatMap((item) =>
              item.kind === "passage" ? [item.passageId] : [],
            ),
          });

    const contentBlocks = await this.resolveContentBlocks(
      input.orgId,
      ordered,
      hitsByPassageId,
    );
    const items: RetrievalItem[] = ordered.map((item) => {
      if (item.kind === "qa") {
        return toPublicItem(item, []);
      }
      if (item.kind !== "passage") {
        return toPublicItem(item, input.includeEvidence === false ? [] : item.evidence);
      }
      const mapped = toPublicItem(item, evidence.get(item.passageId) ?? []);
      const blocks = contentBlocks.get(item.passageId);
      return mapped.kind === "passage" && blocks !== undefined && blocks.length > 0
        ? { ...mapped, contentBlocks: blocks }
        : mapped;
    });
    return this.finish(input, this.output(mode, degraded, items, started));
  }

  private async resolveContentBlocks(
    orgId: number,
    items: RankedItem[],
    hitsByPassageId: Map<number, PassageHit>,
  ): Promise<Map<number, RetrievalContentBlock[]>> {
    if (this.deps.assets === undefined) return new Map();
    const requests = items.flatMap((item) => {
      if (item.kind !== "passage") return [];
      const hit = hitsByPassageId.get(item.passageId);
      if (hit === undefined || hit.blockRefs.length === 0) return [];
      return [
        {
          key: item.passageId,
          documentVersionPublicId: item.documentVersionPublicId,
          blockRefs: hit.blockRefs,
        },
      ];
    });
    if (requests.length === 0) return new Map();
    try {
      return await this.deps.assets.resolve({ orgId, items: requests });
    } catch {
      // Structured blocks are a display enhancement; never fail retrieval for them.
      return new Map();
    }
  }

  private async finish(
    input: RetrievalInput,
    output: RetrievalOutput,
  ): Promise<RetrievalOutput> {
    if (this.deps.onQuery !== undefined) {
      try {
        await this.deps.onQuery({ input, output });
      } catch {
        // Audit side effects must never fail or delay a retrieval response.
      }
    }
    return output;
  }

  private async expand(
    orgId: number,
    namespaceId: number,
    query: string,
  ): Promise<string> {
    if (this.deps.expand === undefined) {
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

  /** Only `acl_truncated` candidates need the per-document fallback; fail closed. */
  private async dropUnreadableTruncated(
    items: RankedItem[],
    input: RetrievalInput,
  ): Promise<RankedItem[]> {
    const truncated = items.filter(
      (item): item is RankedItem & { kind: "passage" } =>
        item.kind === "passage" && item.truncated,
    );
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
    return items.filter((item) => {
      if (item.kind !== "passage") return true;
      return !item.truncated || readable.has(item.documentId);
    });
  }

  private async rerank(
    orgId: number,
    query: string,
    items: RankedItem[],
    degraded: Set<RetrievalDegradation>,
  ): Promise<RankedItem[]> {
    // Curated QA pairs are matched by their stored question text, not by
    // passage similarity. Sending their short answer to the passage reranker
    // produces near-zero scores and pushes them below ordinary passages, so
    // keep them out of the rerank pool and preserve their match priority.
    const qaItems = items.filter((item) => item.kind === "qa");
    const candidates = items.filter((item) => item.kind !== "qa");
    if (candidates.length === 0) return items;
    const firstPool = candidates.slice(0, this.config.rerankCandidates);
    const rest = candidates.slice(this.config.rerankCandidates);
    const titleHeadingMatches = candidates.filter(
      (item) => item.headingMatch && item.titleMatch && !item.isToc,
    );
    const headingMatches = candidates.filter(
      (item) => item.headingMatch && !item.titleMatch && !item.isToc,
    );
    const titleMatches = rest.filter(
      (item) => item.titleMatch && !item.headingMatch && !item.isToc,
    );
    let pool: RankedItem[] = firstPool;
    let tail: RankedItem[] = rest;
    if (titleHeadingMatches.length > 0 || headingMatches.length > 0 || titleMatches.length > 0) {
      // Ensure passages whose title/heading path matches the question (e.g.
      // "钻机技术协议第二部分...") enter the rerank pool even when their raw
      // recall fell below the cutoff.
      const selected: RankedItem[] = [];
      const selectedSet = new Set<RankedItem>();
      for (const item of [
        ...titleHeadingMatches,
        ...titleMatches,
        ...headingMatches,
        ...firstPool,
      ]) {
        if (selectedSet.has(item)) continue;
        selectedSet.add(item);
        selected.push(item);
        if (selected.length >= this.config.rerankCandidates) break;
      }
      pool = selected;
      tail = candidates.filter((item) => !selectedSet.has(item));
    }
    let results: Array<{ index: number; score: number }> | null = null;
    try {
      results = await this.deps.reranker.rerank({
        orgId,
        query,
        documents: pool.map((item) => rerankDocumentText(item)),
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
    return [...reranked, ...tail, ...qaItems];
  }

  private output(
    mode: EffectiveRetrievalMode,
    degraded: Set<RetrievalDegradation>,
    items: RetrievalItem[],
    started: number,
  ): RetrievalOutput {
    return {
      mode,
      degraded: [...degraded],
      tookMs: this.now().getTime() - started,
      items,
    };
  }
}

/** Internal item adds the transient truncation flag used by the ACL fallback. */
type RankedItem = RetrievalItem & {
  documentTitle?: string | undefined;
  truncated: boolean;
  rerank: number | null;
  titleMatch: boolean;
  headingMatch: boolean;
  isToc: boolean;
};

function normalizeTitleText(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,6}$/i, "")
    .replace(/[\s\-_.·（）()【】\[\]《》]+/g, "");
}

function trigramsOf(value: string): string[] {
  const result: string[] = [];
  for (let index = 0; index + 3 <= value.length; index += 1) {
    result.push(value.slice(index, index + 3));
  }
  return result;
}

function headingMatchesQuery(
  headingPath: string[],
  query: string,
  documentTitle?: string,
): boolean {
  if (headingPath.length === 0) return false;
  const q = normalizeTitleText(query.trim());
  if (q.length < 3) return false;
  // Ignore trigrams that merely repeat the document title (e.g. "钻机技术" from
  // "钻机技术协议...") so a generic title mention does not mark every heading as a match.
  const title = documentTitle === undefined ? "" : normalizeTitleText(documentTitle.trim());
  const titleTrigrams = new Set(title.length >= 3 ? trigramsOf(title) : []);
  const queryTrigrams = new Set(trigramsOf(q).filter((trigram) => !titleTrigrams.has(trigram)));
  if (queryTrigrams.size === 0) return false;
  for (const heading of headingPath) {
    const h = normalizeTitleText(heading.trim());
    if (h.length < 3) continue;
    for (const trigram of trigramsOf(h)) {
      if (queryTrigrams.has(trigram)) return true;
    }
  }
  return false;
}

function isTocContent(content: string): boolean {
  const head = content.slice(0, 160);
  if (!/目录|contents|table of contents/i.test(head)) return false;
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const pageLines = lines.filter(
    (line) => line.length <= 100 && /\d+\s*$/.test(line),
  );
  return pageLines.length >= 3;
}

function titleMatchesQuery(title: string | undefined, query: string): boolean {
  if (title === undefined || title.trim() === "") return false;
  const q = normalizeTitleText(query.trim());
  const t = normalizeTitleText(title.trim());
  if (q.length < 2 || t.length < 2) return false;
  return t.includes(q) || (t.length >= 4 && q.includes(t));
}

function rerankDocumentText(item: RankedItem): string {
  const content =
    item.content.length <= RERANK_DOCUMENT_MAX_CHARS
      ? item.content
      : item.content.slice(0, RERANK_DOCUMENT_MAX_CHARS);
  const title =
    item.kind === "passage"
      ? item.documentTitle?.trim()
      : item.kind === "qa"
        ? undefined
        : item.title.trim();
  if (title === undefined || title === "") return content;
  return `${title}\n${content}`.slice(0, RERANK_DOCUMENT_MAX_CHARS);
}

function qaItemOf(hit: QaHit): RankedItem {
  return {
    kind: "qa",
    qaPublicId: hit.publicId,
    question: hit.question,
    namespaceId: hit.namespaceId,
    content: hit.answer,
    createdAt: hit.createdAt,
    tokenCount: estimateTokens(hit.answer),
    ...(hit.sourceDocumentPublicId === undefined
      ? {}
      : { sourceDocumentPublicId: hit.sourceDocumentPublicId }),
    ...(hit.sourceSheetPublicId === undefined
      ? {}
      : { sourceSheetPublicId: hit.sourceSheetPublicId }),
    ...(hit.sourceRow === undefined ? {} : { sourceRow: hit.sourceRow }),
    // A stored answer is an exact question match; rank it ahead of passages.
    scores: { recall: 1 + hit.score, rerank: null, final: 1 + hit.score },
    truncated: false,
    rerank: null,
    titleMatch: false,
    headingMatch: false,
    isToc: false,
  };
}

/** Graph hits carry port-side ACL/evidence; no token budget is applied to them. */
function graphItemOf(hit: GraphSearchHit, recall: number, namespaceId: number): RankedItem {
  return {
    kind: hit.kind,
    publicId: hit.publicId,
    namespaceId,
    title: hit.title,
    content: hit.content,
    scores: { recall, rerank: null, final: recall },
    evidence: hit.evidence.map((ref) => ({
      publicId: ref.publicId,
      type: ref.type,
      page: ref.page,
      blockId: ref.blockId ?? "",
    })),
    truncated: false,
    rerank: null,
    titleMatch: false,
    headingMatch: false,
    isToc: false,
  };
}

const PART_QUERY = /第\s*([一二三四五六七八九十百零〇两\d]+)\s*部分/;
const PART_QUERY_ALL = /第\s*([一二三四五六七八九十百零〇两\d]+)\s*部分/g;

function parseChineseNumber(raw: string): number | undefined {
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  let total = 0;
  let current = 0;
  for (const char of raw) {
    const digit = digits[char];
    if (digit !== undefined) {
      current = digit;
      continue;
    }
    if (char === "十") {
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
      continue;
    }
    if (char === "百") {
      total += (current === 0 ? 1 : current) * 100;
      current = 0;
      continue;
    }
    return undefined;
  }
  return total + current;
}

function parsePartNumber(raw: string): number | undefined {
  if (/^\d+$/.test(raw)) return Number(raw);
  return parseChineseNumber(raw);
}

function partNumberOf(text: string): number | undefined {
  const match = PART_QUERY.exec(text);
  if (match === null) return undefined;
  return parsePartNumber(match[1]!);
}

function partNumbersOf(text: string): number[] {
  const numbers = new Set<number>();
  for (const match of text.matchAll(PART_QUERY_ALL)) {
    const value = parsePartNumber(match[1]!);
    if (value !== undefined) numbers.add(value);
  }
  return [...numbers];
}

const TEMPLATE_KEYWORDS = /文档|知识库|售后|产品/g;
const QUESTION_TAILS =
  /(?:讲了什么|说了什么|是什么意思|是什么内容|是什么|有什么要求|有哪些要求|包括哪些|有什么|有哪些|什么内容|怎么规定|如何规定|怎么样|怎么|如何|有什么区别|的区别|有什么不同|内容是什么|吗|呢)+$/u;

/** Strips template keywords, polite prefixes and question tails so only the requested scope remains. */
function cleanScopePhrase(raw: string): string {
  let value = normalizeTitleText(raw.replace(TEMPLATE_KEYWORDS, ""));
  value = value.replace(/^(?:请问|请|关于|有关)+/u, "");
  for (let round = 0; round < 3; round += 1) {
    const next = value.replace(QUESTION_TAILS, "");
    if (next === value) break;
    value = next;
  }
  return value;
}

function headingMatchesScopePhrase(heading: string, phrase: string): boolean {
  const normalizedHeading = normalizeTitleText(heading.trim());
  const match = PART_QUERY.exec(heading);
  const beyondPart =
    match === null ? normalizedHeading : normalizeTitleText(heading.slice(match.index + match[0].length));
  if (beyondPart.length === 0 || phrase.length === 0) return false;
  // Single-letter headings such as "A" are meaningful; single CJK characters are too noisy.
  if (beyondPart.length === 1 && !/[a-z0-9]/.test(beyondPart)) return false;
  if (phrase.length === 1 && !/[a-z0-9]/.test(phrase)) return false;
  return (
    beyondPart === phrase ||
    beyondPart.includes(phrase) ||
    phrase.startsWith(beyondPart) ||
    (beyondPart.length >= 3 && phrase.includes(beyondPart)) ||
    normalizedHeading.includes(phrase)
  );
}

function itemMatchesPart(item: RankedItem & { kind: "passage" }, part: number): boolean {
  if (item.headingPath.some((heading) => partNumberOf(heading) === part)) return true;
  // v3 inlines deeper headings into content; only use the head of the content as fallback.
  const head = item.content.slice(0, 500);
  return partNumbersOf(head).includes(part);
}

/**
 * Restricts retrieval to an explicitly named document and/or part heading
 * ("第二部分..." / "钻机技术协议第三部分"). If no candidate carries the named
 * part (missing recall, inlined headings, different numbering), fall back to the
 * original candidates instead of returning an empty result. QA and graph items
 * carry no heading hierarchy and are kept.
 */
function applyQueryScope(items: RankedItem[], query: string): RankedItem[] {
  const parts = partNumbersOf(query);
  if (parts.length === 0) return items;

  const passages = items.filter(
    (item): item is RankedItem & { kind: "passage" } => item.kind === "passage",
  );
  // Drop question tails and template keywords so heading phrases match reliably.
  const scopeText = cleanScopePhrase(query);
  const titleCandidates = [
    ...new Set(
      passages
        .map((item) => (item.documentTitle === undefined ? "" : normalizeTitleText(item.documentTitle)))
        .filter((title) => title.length >= 4 && scopeText.includes(title)),
    ),
  ].sort((a, b) => b.length - a.length);

  // Prefer the most specific title match so nested names do not over-broaden.
  const longest = titleCandidates[0];
  const titleFilter =
    longest === undefined
      ? undefined
      : new Set(titleCandidates.filter((title) => title.length === longest.length));
  const titleScoped =
    titleFilter === undefined
      ? passages
      : passages.filter((item) => {
          const title = item.documentTitle === undefined ? "" : normalizeTitleText(item.documentTitle);
          return titleFilter.has(title);
        });
  const scoped = titleScoped.length > 0 ? titleScoped : passages;
  const partItems = scoped.filter((item) => parts.some((part) => itemMatchesPart(item, part)));
  if (partItems.length === 0) return scoped;
  if (parts.length > 1) return partItems;

  const partMatch = PART_QUERY.exec(query);
  const phraseRaw =
    partMatch === null ? "" : query.slice((partMatch.index ?? 0) + partMatch[0].length);
  const phrase = cleanScopePhrase(phraseRaw);
  if (phrase.length === 0) return partItems;
  const phraseItems = partItems.filter((item) =>
    item.headingPath.some((heading) => headingMatchesScopePhrase(heading, phrase)),
  );
  return phraseItems.length > 0 ? phraseItems : partItems;
}

function itemOf(
  hit: PassageHit,
  recall: number,
  query: string,
  asksToc: boolean,
): RankedItem {
  return {
    kind: "passage",
    passageId: hit.passageId,
    passagePublicId: hit.passagePublicId,
    documentId: hit.documentId,
    documentPublicId: hit.documentPublicId,
    ...(hit.documentTitle === undefined ? {} : { documentTitle: hit.documentTitle }),
    documentVersionId: hit.documentVersionId,
    documentVersionPublicId: hit.documentVersionPublicId,
    namespaceId: hit.namespaceId,
    content: hit.content,
    contentType: hit.contentType,
    headingPath: hit.headingPath,
    ...(hit.createdAt === undefined ? {} : { createdAt: hit.createdAt }),
    ...(hit.tokenCount === undefined ? {} : { tokenCount: hit.tokenCount }),
    pageStart: hit.pageStart,
    pageEnd: hit.pageEnd,
    scores: { recall, rerank: null, final: recall },
    evidence: [],
    truncated: hit.aclTruncated,
    rerank: null,
    titleMatch: titleMatchesQuery(hit.documentTitle, query),
    headingMatch: headingMatchesQuery(hit.headingPath, query, hit.documentTitle),
    isToc: !asksToc && isTocContent(hit.content),
  };
}

function toPublicItem(item: RankedItem, evidence: RetrievalEvidenceRef[]): RetrievalItem {
  if (item.kind === "qa") {
    const {
      qaPublicId,
      namespaceId,
      content,
      question,
      createdAt,
      tokenCount,
      scores,
      sourceDocumentPublicId,
      sourceSheetPublicId,
      sourceRow,
    } = item;
    return {
      kind: "qa",
      qaPublicId,
      question,
      namespaceId,
      content,
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(tokenCount === undefined ? {} : { tokenCount }),
      ...(sourceDocumentPublicId === undefined ? {} : { sourceDocumentPublicId }),
      ...(sourceSheetPublicId === undefined ? {} : { sourceSheetPublicId }),
      ...(sourceRow === undefined ? {} : { sourceRow }),
      scores,
    };
  }
  if (item.kind !== "passage") {
    const { publicId, namespaceId, title, content, createdAt, tokenCount, scores } = item;
    return {
      kind: item.kind,
      publicId,
      namespaceId,
      title,
      content,
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(tokenCount === undefined ? {} : { tokenCount }),
      scores,
      evidence,
    };
  }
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
    headingPath,
    createdAt,
    tokenCount,
    pageStart,
    pageEnd,
    scores,
  } = item;
  return {
    kind: "passage",
    passageId,
    passagePublicId,
    documentId,
    documentPublicId,
    documentVersionId,
    documentVersionPublicId,
    namespaceId,
    content,
    contentType,
    headingPath,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(tokenCount === undefined ? {} : { tokenCount }),
    pageStart,
    pageEnd,
    scores,
    evidence,
  };
}

function compareItems(a: RankedItem, b: RankedItem): number {
  if (a.kind === "qa" || b.kind === "qa") {
    if (a.kind === "qa" && b.kind === "qa") {
      if (a.scores.recall !== b.scores.recall) {
        return b.scores.recall - a.scores.recall;
      }
      return a.qaPublicId.localeCompare(b.qaPublicId);
    }
    return a.kind === "qa" ? -1 : 1;
  }
  if (a.isToc !== b.isToc) {
    return a.isToc ? 1 : -1;
  }
  if (a.titleMatch !== b.titleMatch) {
    return a.titleMatch ? -1 : 1;
  }
  if (a.headingMatch !== b.headingMatch) {
    return a.headingMatch ? -1 : 1;
  }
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
  if (a.kind === "passage" && b.kind === "passage") {
    return a.passageId - b.passageId;
  }
  if (a.kind !== "passage" && b.kind !== "passage") {
    const order = GRAPH_KIND_ORDER[a.kind] - GRAPH_KIND_ORDER[b.kind];
    return order !== 0 ? order : a.publicId.localeCompare(b.publicId);
  }
  // Full ties: graph knowledge before passages (QA is handled above).
  return a.kind === "passage" ? 1 : -1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}