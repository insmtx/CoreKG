import { describe, expect, it } from "vitest";
import {
  DEFAULT_RETRIEVAL_CONFIG,
  resolveRetrievalConfig,
} from "../src/domain/retrieval-config.js";
import { DEFAULT_INTENT_WEIGHTS } from "../src/domain/intent-weights.js";

describe("resolveRetrievalConfig", () => {
  it("uses defaults when env is empty", () => {
    expect(resolveRetrievalConfig({})).toEqual(DEFAULT_RETRIEVAL_CONFIG);
  });

  it("reads overrides and ignores invalid values", () => {
    const config = resolveRetrievalConfig({
      RRF_K: "20",
      RRF_SEMANTIC_WEIGHT: "0.8",
      RRF_KEYWORD_WEIGHT: "0.2",
      VECTOR_SIMILARITY_THRESHOLD: "0.45",
      RETRIEVAL_CANDIDATE_LIMIT: "80",
      RERANK_CANDIDATES: "30",
      RETRIEVAL_MODE_DEFAULT: "exact",
    });
    expect(config).toEqual({
      rrfK: 20,
      rrfSemanticWeight: 0.8,
      rrfKeywordWeight: 0.2,
      rrfGraphWeight: 0.5,
      intentWeights: DEFAULT_INTENT_WEIGHTS,
      vectorSimilarityThreshold: 0.45,
      candidateLimit: 80,
      rerankCandidates: 30,
      defaultMode: "exact",
    });
    expect(
      resolveRetrievalConfig({
        RRF_K: "-1",
        RRF_SEMANTIC_WEIGHT: "2",
        VECTOR_SIMILARITY_THRESHOLD: "nope",
        RETRIEVAL_MODE_DEFAULT: "unknown",
      }),
    ).toEqual(DEFAULT_RETRIEVAL_CONFIG);
  });
});
