import { RRF_K, RERANK_CANDIDATES } from "./rrf.js";

export type EffectiveRetrievalMode = "semantic" | "exact";

export interface RetrievalConfig {
  rrfK: number;
  /** Vector weight in semantic mode (default 0.7); exact mode swaps the two weights. */
  rrfSemanticWeight: number;
  /** Keyword weight in semantic mode (default 0.3). */
  rrfKeywordWeight: number;
  vectorSimilarityThreshold: number;
  /** Per-retriever candidate count before fusion. */
  candidateLimit: number;
  rerankCandidates: number;
  defaultMode: EffectiveRetrievalMode;
}

export const DEFAULT_RETRIEVAL_CONFIG: RetrievalConfig = {
  rrfK: RRF_K,
  rrfSemanticWeight: 0.7,
  rrfKeywordWeight: 0.3,
  vectorSimilarityThreshold: 0.3,
  candidateLimit: 200,
  rerankCandidates: RERANK_CANDIDATES,
  defaultMode: "semantic",
};

function positiveNumber(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  options: { min?: number; max?: number } = {},
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  const min = options.min ?? 0;
  const max = options.max ?? Number.POSITIVE_INFINITY;
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export function resolveRetrievalConfig(env: NodeJS.ProcessEnv = process.env): RetrievalConfig {
  const defaultMode = env.RETRIEVAL_MODE_DEFAULT?.trim().toLowerCase() === "exact"
    ? "exact"
    : "semantic";
  return {
    rrfK: positiveNumber(env, "RRF_K", DEFAULT_RETRIEVAL_CONFIG.rrfK, { min: 1 }),
    rrfSemanticWeight: positiveNumber(
      env,
      "RRF_SEMANTIC_WEIGHT",
      DEFAULT_RETRIEVAL_CONFIG.rrfSemanticWeight,
      { min: 0, max: 1 },
    ),
    rrfKeywordWeight: positiveNumber(
      env,
      "RRF_KEYWORD_WEIGHT",
      DEFAULT_RETRIEVAL_CONFIG.rrfKeywordWeight,
      { min: 0, max: 1 },
    ),
    vectorSimilarityThreshold: positiveNumber(
      env,
      "VECTOR_SIMILARITY_THRESHOLD",
      DEFAULT_RETRIEVAL_CONFIG.vectorSimilarityThreshold,
      { min: -1, max: 1 },
    ),
    candidateLimit: positiveNumber(
      env,
      "RETRIEVAL_CANDIDATE_LIMIT",
      DEFAULT_RETRIEVAL_CONFIG.candidateLimit,
      { min: 1 },
    ),
    rerankCandidates: positiveNumber(
      env,
      "RERANK_CANDIDATES",
      DEFAULT_RETRIEVAL_CONFIG.rerankCandidates,
      { min: 1 },
    ),
    defaultMode,
  };
}
