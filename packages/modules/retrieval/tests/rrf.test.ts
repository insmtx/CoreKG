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
      { chunkId: 20, score: 1 / 62 + 1 / 61, bestRank: 1 },
      { chunkId: 10, score: 1 / 61, bestRank: 1 },
      { chunkId: 30, score: 1 / 62, bestRank: 2 },
    ]);
  });

  it("breaks equal scores by best rank, then chunk id", () => {
    const fused = fuseRankings([[1], [2]]);
    expect(fused.map((entry) => entry.chunkId)).toEqual([1, 2]);
  });

  it("returns an empty list for empty rankings", () => {
    expect(fuseRankings([[], []])).toEqual([]);
  });
});
