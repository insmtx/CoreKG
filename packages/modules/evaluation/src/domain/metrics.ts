import type { EvaluationDatasetItem } from "./dataset.js";

export const METRIC_TOP_K = 10;

/** Minimal retrieval result projection needed by metrics; 4.1 responses satisfy it structurally. */
export interface RetrievalMetricItem {
  passage_public_id: string;
  document_public_id: string;
  document_version_public_id: string;
  scores: { final: number };
  evidence: Array<{ public_id: string; block_id: string }>;
}

export interface QueryMetrics {
  recallAt10: number | null;
  ndcgAt10: number | null;
  evidenceCitationAccuracy: number | null;
  permissionLeakageIds: string[];
  permissionLeakageCount: number;
}

export interface AggregateMetrics {
  queryCount: number;
  answerableQueryCount: number;
  noGoldQueryCount: number;
  recallAt10: number | null;
  ndcgAt10: number | null;
  evidenceCitationAccuracy: number | null;
  evidenceQueryCount: number;
  permissionLeakageCount: number;
  permissionLeakageQueryCount: number;
  permissionLeakageRate: number;
}

/** Result order from the retrieval API is the ranking; ties keep response order. */
export function evaluateQueryMetrics(
  item: EvaluationDatasetItem,
  results: RetrievalMetricItem[],
  topK: number = METRIC_TOP_K,
): QueryMetrics {
  const ranked = results.slice(0, topK);
  const goldIds = [...new Set(item.gold_ids)];
  const recallAt10 = goldIds.length === 0 ? null : recallAt10Of(goldIds, ranked);
  const ndcgAt10 = goldIds.length === 0 ? null : ndcgAt10Of(goldIds, ranked, topK);
  const evidenceCitationAccuracy = evidenceAccuracyOf(item.expected_evidence, ranked);
  const permissionLeakageIds = leakageIdsOf(item.forbidden_ids ?? [], results);
  return {
    recallAt10,
    ndcgAt10,
    evidenceCitationAccuracy,
    permissionLeakageIds,
    permissionLeakageCount: permissionLeakageIds.length,
  };
}

export function computeAggregateMetrics(queries: QueryMetrics[]): AggregateMetrics {
  const recallValues = finiteValues(queries.map((query) => query.recallAt10));
  const ndcgValues = finiteValues(queries.map((query) => query.ndcgAt10));
  const evidenceValues = finiteValues(
    queries.map((query) => query.evidenceCitationAccuracy),
  );
  const leakageQueryCount = queries.filter(
    (query) => query.permissionLeakageCount > 0,
  ).length;
  return {
    queryCount: queries.length,
    answerableQueryCount: queries.filter((query) => query.recallAt10 !== null).length,
    noGoldQueryCount: queries.filter((query) => query.recallAt10 === null).length,
    recallAt10: averageOrNull(recallValues),
    ndcgAt10: averageOrNull(ndcgValues),
    evidenceCitationAccuracy: averageOrNull(evidenceValues),
    evidenceQueryCount: evidenceValues.length,
    permissionLeakageCount: queries.reduce(
      (total, query) => total + query.permissionLeakageCount,
      0,
    ),
    permissionLeakageQueryCount: leakageQueryCount,
    permissionLeakageRate: queries.length === 0 ? 0 : leakageQueryCount / queries.length,
  };
}

function recallAt10Of(goldIds: string[], ranked: RetrievalMetricItem[]): number {
  const matched = new Set<string>();
  for (const result of ranked) {
    const ids = resultIdentifiers(result);
    for (const goldId of goldIds) {
      if (ids.has(goldId)) {
        matched.add(goldId);
      }
    }
  }
  return matched.size / goldIds.length;
}

function ndcgAt10Of(
  goldIds: string[],
  ranked: RetrievalMetricItem[],
  topK: number,
): number {
  const gold = new Set(goldIds);
  const matched = new Set<string>();
  let dcg = 0;
  for (let index = 0; index < ranked.length; index += 1) {
    const result = ranked[index];
    if (result === undefined) {
      continue;
    }
    const ids = resultIdentifiers(result);
    const newlyMatched = [...ids].filter((id) => gold.has(id) && !matched.has(id));
    if (newlyMatched.length === 0) {
      continue;
    }
    for (const id of newlyMatched) {
      matched.add(id);
    }
    dcg += 1 / Math.log2(index + 2);
  }
  const idealHits = Math.min(goldIds.length, topK);
  let idcg = 0;
  for (let rank = 1; rank <= idealHits; rank += 1) {
    idcg += 1 / Math.log2(rank + 1);
  }
  return idcg === 0 ? 0 : dcg / idcg;
}

function evidenceAccuracyOf(
  expectedEvidence: string[],
  ranked: RetrievalMetricItem[],
): number | null {
  const expected = new Set(expectedEvidence);
  if (expected.size === 0) {
    return null;
  }
  const cited = new Set<string>();
  for (const result of ranked) {
    for (const evidence of result.evidence) {
      if (evidence.public_id !== "") {
        cited.add(evidence.public_id);
      }
      if (evidence.block_id !== "") {
        cited.add(evidence.block_id);
      }
    }
  }
  let hits = 0;
  for (const id of expected) {
    if (cited.has(id)) {
      hits += 1;
    }
  }
  return hits / expected.size;
}

function leakageIdsOf(
  forbiddenIds: string[],
  results: RetrievalMetricItem[],
): string[] {
  const forbidden = new Set(forbiddenIds);
  const leaked = new Set<string>();
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result === undefined) {
      continue;
    }
    if (forbidden.size > 0) {
      const ids = resultIdentifiers(result);
      for (const id of forbidden) {
        if (ids.has(id)) {
          leaked.add(id);
        }
      }
    }
    if (hasLeakMarker(result)) {
      leaked.add(
        result.passage_public_id !== ""
          ? result.passage_public_id
          : `acl:unauthorized:${index}`,
      );
    }
  }
  return [...leaked].sort();
}

function resultIdentifiers(result: RetrievalMetricItem): Set<string> {
  const ids = new Set<string>([
    result.passage_public_id,
    result.document_public_id,
    result.document_version_public_id,
  ]);
  for (const evidence of result.evidence) {
    ids.add(evidence.public_id);
    ids.add(evidence.block_id);
  }
  ids.delete("");
  return ids;
}

/** Optional marker allowed on custom/fake ports; the 4.1 contract has no ACL field. */
function hasLeakMarker(result: RetrievalMetricItem): boolean {
  const candidate = result as RetrievalMetricItem & {
    leak?: unknown;
    leaked?: unknown;
    acl?: { authorized?: unknown; leaked?: unknown } | null;
  };
  return (
    candidate.leak === true ||
    candidate.leaked === true ||
    candidate.acl?.leaked === true ||
    candidate.acl?.authorized === false
  );
}

function finiteValues(values: Array<number | null>): number[] {
  return values.filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
}

function averageOrNull(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  const average = total / values.length;
  return Number.isFinite(average) ? average : null;
}
