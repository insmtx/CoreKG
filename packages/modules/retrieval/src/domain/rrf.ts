export const RRF_K = 60;
export const RERANK_CANDIDATES = 50;
export const DEFAULT_TOP_K = 10;

export interface FusedRank {
  chunkId: number;
  score: number;
  bestRank: number;
}

/**
 * Reciprocal rank fusion: score = Σ 1 / (k + rank), rank is 1-based.
 * Ties fall back to the best single rank, then chunk id, so output is stable.
 */
export function fuseRankings(rankings: number[][], k = RRF_K): FusedRank[] {
  const fused = new Map<number, { score: number; bestRank: number }>();
  for (const ranking of rankings) {
    ranking.forEach((chunkId, index) => {
      const rank = index + 1;
      const current = fused.get(chunkId);
      const contribution = 1 / (k + rank);
      if (current === undefined) {
        fused.set(chunkId, { score: contribution, bestRank: rank });
        return;
      }
      current.score += contribution;
      current.bestRank = Math.min(current.bestRank, rank);
    });
  }
  return [...fused.entries()]
    .map(([chunkId, value]) => ({ chunkId, ...value }))
    .sort(
      (a, b) => b.score - a.score || a.bestRank - b.bestRank || a.chunkId - b.chunkId,
    );
}
