import { describe, expect, it } from "vitest";
import { fuseRankings, RRF_K } from "../src/domain/rrf.js";

describe("fuseRankings", () => {
  it("sums reciprocal ranks from both retrievers with k=60", () => {
    expect(RRF_K).toBe(60);
    const fused = fuseRankings([
      [10, 20],
      [20, 30],
    ]);
    expect(fused).toEqual([
      { id: 20, score: 1 / 62 + 1 / 61, bestRank: 1 },
      { id: 10, score: 1 / 61, bestRank: 1 },
      { id: 30, score: 1 / 62, bestRank: 2 },
    ]);
  });

  it("breaks equal scores by best rank, then id", () => {
    const fused = fuseRankings([[1], [2]]);
    expect(fused.map((entry) => entry.id)).toEqual([1, 2]);
  });

  it("returns an empty list for empty rankings", () => {
    expect(fuseRankings([[], []])).toEqual([]);
  });

  it("applies per-list weights and custom k", () => {
    const fused = fuseRankings([[10], [20]], { k: 60, weights: [0.3, 0.7] });
    expect(fused[0]).toMatchObject({ id: 20, score: 0.7 / 61 });
    expect(fused[1]).toMatchObject({ id: 10, score: 0.3 / 61 });
  });
});
