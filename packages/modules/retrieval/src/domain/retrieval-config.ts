import { RRF_K, RERANK_CANDIDATES } from "./rrf.js";
import {
  DEFAULT_INTENT_WEIGHTS,
  mergeIntentWeights,
  type IntentWeightKey,
  type IntentWeightOverrides,
  type IntentWeightTable,
  type IntentWeights,
  type RetrievalIntent,
} from "./intent-weights.js";

export type EffectiveRetrievalMode = "semantic" | "exact";

export interface RetrievalConfig {
  rrfK: number;
  /** Vector weight in semantic mode (default 0.7); exact mode swaps the two weights. */
  rrfSemanticWeight: number;
  /** Keyword weight in semantic mode (default 0.3). */
  rrfKeywordWeight: number;
  /** Graph ranking weight in RRF fusion (default 0.5); 0 keeps graph hits last. */
  rrfGraphWeight: number;
  /** Per-intent list weights applied on top of the mode/graph weights. */
  intentWeights: IntentWeightTable;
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
  rrfGraphWeight: 0.5,
  intentWeights: DEFAULT_INTENT_WEIGHTS,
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

const INTENTS: readonly RetrievalIntent[] = ["exact_fact", "explanatory", "general"];
const INTENT_KEYS: readonly IntentWeightKey[] = [
  "entity",
  "relation",
  "fact",
  "event",
  "docSemantic",
  "docKeyword",
];

/** Invalid JSON or shapes fall back to the plan defaults; never fail config load. */
function intentWeightsFromEnv(env: NodeJS.ProcessEnv): IntentWeightTable {
  const raw = env.GRAPH_INTENT_WEIGHTS_JSON;
  if (raw === undefined || raw.trim() === "") return DEFAULT_INTENT_WEIGHTS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_INTENT_WEIGHTS;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return DEFAULT_INTENT_WEIGHTS;
  }
  const overrides: IntentWeightOverrides = {};
  for (const intent of INTENTS) {
    const value = (parsed as Record<string, unknown>)[intent];
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const weights: Partial<IntentWeights> = {};
    for (const key of INTENT_KEYS) {
      const weight = (value as Record<string, unknown>)[key];
      if (typeof weight === "number") weights[key] = weight;
    }
    overrides[intent] = weights;
  }
  return mergeIntentWeights(DEFAULT_INTENT_WEIGHTS, overrides);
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
    rrfGraphWeight: positiveNumber(
      env,
      "RRF_GRAPH_WEIGHT",
      DEFAULT_RETRIEVAL_CONFIG.rrfGraphWeight,
      { min: 0 },
    ),
    intentWeights: intentWeightsFromEnv(env),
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
