export const RRF_K = 60;
export const RERANK_CANDIDATES = 50;
export const DEFAULT_TOP_K = 10;

export interface FusedRank<T extends string | number = number> {
  id: T;
  score: number;
  bestRank: number;
}

export interface FuseRankingsOptions {
  k?: number;
  /** Weight applied to each ranking list; defaults to 1 for every list. */
  weights?: readonly number[];
}

/**
 * Weighted reciprocal rank fusion: score = Σ weight_i / (k + rank_i),
 * rank is 1-based. Ties fall back to the best single rank, then id, so output
 * is stable. Ids may be numeric (passages) or string keys (graph targets).
 */
export function fuseRankings<T extends string | number>(
  rankings: T[][],
  options: FuseRankingsOptions = {},
): FusedRank<T>[] {
  const k = options.k ?? RRF_K;
  const fused = new Map<T, { score: number; bestRank: number }>();
  rankings.forEach((ranking, listIndex) => {
    const weight = options.weights?.[listIndex] ?? 1;
    ranking.forEach((id, index) => {
      const rank = index + 1;
      const current = fused.get(id);
      const contribution = weight / (k + rank);
      if (current === undefined) {
        fused.set(id, { score: contribution, bestRank: rank });
        return;
      }
      current.score += contribution;
      current.bestRank = Math.min(current.bestRank, rank);
    });
  });
  return [...fused.entries()]
    .map(([id, value]) => ({ id, ...value }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.bestRank - b.bestRank ||
        (typeof a.id === "number" && typeof b.id === "number"
          ? a.id - b.id
          : String(a.id) < String(b.id)
            ? -1
            : String(a.id) > String(b.id)
              ? 1
              : 0),
    );
}