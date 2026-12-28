import type { GraphSearchKind } from "@corekg/semantic";

export type RetrievalIntent = "exact_fact" | "explanatory" | "general";

export type IntentWeightKey = GraphSearchKind | "docSemantic" | "docKeyword";

/** Per-intent RRF list weights: the four graph kinds plus the two document lists. */
export type IntentWeights = Record<IntentWeightKey, number>;

export type IntentWeightTable = Record<RetrievalIntent, IntentWeights>;

export type IntentWeightOverrides = Partial<Record<RetrievalIntent, Partial<IntentWeights>>>;

/** Plan §3.3 weight table; exact-fact questions favour facts/relations over prose. */
export const DEFAULT_INTENT_WEIGHTS: IntentWeightTable = {
  exact_fact: { fact: 1.6, relation: 1.3, entity: 0.9, event: 0.7, docSemantic: 0.7, docKeyword: 0.5 },
  explanatory: { fact: 1.0, relation: 1.2, entity: 0.9, event: 0.9, docSemantic: 1.2, docKeyword: 1.0 },
  general: { fact: 1.0, relation: 1.0, entity: 1.0, event: 1.0, docSemantic: 1.0, docKeyword: 1.0 },
};

// Exact-fact patterns win over explanatory ones: "how many" is a fact question.
const EXACT_FACT_PATTERN =
  /法人|法定代表|是谁|谁|什么时候|何时|多少钱|多少|是否|who|when|what is|how many|legal representative|founded|成立时间/i;
const EXPLANATORY_PATTERN =
  /为什么|如何|怎么|解释|综述|总结|概述|原理|流程|why|how|explain|overview|summary/i;

export function classifyIntent(query: string): RetrievalIntent {
  if (EXACT_FACT_PATTERN.test(query)) return "exact_fact";
  if (EXPLANATORY_PATTERN.test(query)) return "explanatory";
  return "general";
}

/** Deep-merges partial overrides; non-finite or negative values are ignored. */
export function mergeIntentWeights(
  base: IntentWeightTable,
  overrides?: IntentWeightOverrides | undefined,
): IntentWeightTable {
  if (overrides === undefined) return base;
  const merged = { ...base };
  for (const intent of Object.keys(merged) as RetrievalIntent[]) {
    const override = overrides[intent];
    if (override === undefined) continue;
    const weights = { ...merged[intent] };
    for (const key of Object.keys(weights) as IntentWeightKey[]) {
      const value = override[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        weights[key] = value;
      }
    }
    merged[intent] = weights;
  }
  return merged;
}