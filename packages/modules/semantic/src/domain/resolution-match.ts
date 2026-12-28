import { createHash } from "node:crypto";
import type { Id } from "@corekg/shared";
import { isEmptyValue, type ResolvedProperty } from "./ontology-resolution.js";
import type { KnowledgeStatus } from "./status.js";

/**
 * Pure deterministic resolution matching (design §6.2, stage 1 task 1.2).
 * No DB/IO here: scoring, cascade, explanation encoding and the reproducible
 * input hash. The application orchestrator loads snapshots through ports.
 */

export const MATCHER_VERSION = "v1";
export const EXPLANATION_SCHEMA_VERSION = 1;
export const RESOLUTION_PROMPT_VERSION = "v2";
export const EMBEDDING_THRESHOLD_DEFAULT = 0.86;
export const NEIGHBOR_THRESHOLD_DEFAULT = 0.5;
/** Layer 6 only judges pairs whose pre-LLM score falls in this band. */
export const LLM_SCORE_MIN = 0.6;
export const LLM_SCORE_MAX = 0.9;

export type ResolutionMethod =
  | "exact_name"
  | "alias"
  | "property"
  | "embedding"
  | "neighbor"
  | "llm";

export const METHOD_LAYER: Record<ResolutionMethod, number> = {
  exact_name: 1,
  alias: 2,
  property: 3,
  embedding: 4,
  neighbor: 5,
  llm: 6,
};

/** Unknown/legacy methods (e.g. `manual`) sort after every cascade layer. */
export function methodLayer(method: string): number {
  return METHOD_LAYER[method as ResolutionMethod] ?? 99;
}

/** One entity's match input snapshot; aliases are already normalized. */
export interface MatchEntitySnapshot {
  id: Id;
  classId: Id;
  classKey: string | null;
  canonicalName: string;
  normalizedName: string;
  aliases: string[];
  properties: Record<string, unknown>;
  status: KnowledgeStatus;
  mergedInto: Id | null;
  description: string;
}

/** A published neighbor reached through one relation type (direction ignored). */
export interface NeighborRef {
  relationKey: string;
  neighborId: Id;
}

export interface RelationMatchPolicy {
  weight: number;
  excludes: boolean;
}

export interface LayerOutcome {
  /** Null when the layer produced no hit. */
  score: number | null;
  evidence: string[];
  negative: string[];
}

export interface LayerResult {
  layer: number;
  method: ResolutionMethod;
  score: number | null;
  evidence: string[];
  skippedReason?: string;
}

export interface LlmJudgment {
  decision: "same" | "different" | "uncertain";
  confidence: number;
  supportingEvidence: string[];
  contradictingEvidence: string[];
  reason: string;
}

/** Full matcher output; persisted as explanation + governance columns. */
export interface CandidateExplanation {
  schemaVersion: number;
  method: ResolutionMethod;
  score: number;
  layers: LayerResult[];
  negativeEvidence: string[];
  llm: LlmJudgment | null;
  degraded: string[];
  matchInputHash: string;
  matcherVersion: string;
  modelProfileId: Id | null;
  promptVersion: string | null;
}

const NO_HIT: LayerOutcome = { score: null, evidence: [], negative: [] };

/** Live for matching: not merged away and not in a terminal negative status. */
export function isLiveEntity(entity: MatchEntitySnapshot): boolean {
  return (
    entity.mergedInto === null &&
    entity.status !== "merged" &&
    entity.status !== "deprecated" &&
    entity.status !== "rejected"
  );
}

/** Same logical class; legacy rows without keys fall back to the class row id. */
export function sameLogicalClass(a: MatchEntitySnapshot, b: MatchEntitySnapshot): boolean {
  if (a.classKey !== null && b.classKey !== null) return a.classKey === b.classKey;
  return a.classId === b.classId;
}

/** Scores persist as numeric(4,3); compare and store at the same precision. */
export function roundScore(score: number): number {
  return Math.min(1, Math.max(0, Math.round(score * 1000) / 1000));
}

/** Layer 1: same namespace/class, equal normalized canonical name, both live. */
export function matchExactName(a: MatchEntitySnapshot, b: MatchEntitySnapshot): LayerOutcome {
  if (!isLiveEntity(a) || !isLiveEntity(b)) return NO_HIT;
  if (!sameLogicalClass(a, b)) return NO_HIT;
  if (a.normalizedName !== b.normalizedName) return NO_HIT;
  return {
    score: 1,
    evidence: [`normalized name '${a.normalizedName}' equal in the same logical class`],
    negative: [],
  };
}

/** Layer 2: canonical↔alias or alias↔alias equality; legacy null class allowed. */
export function matchAlias(a: MatchEntitySnapshot, b: MatchEntitySnapshot): LayerOutcome {
  if (!isLiveEntity(a) || !isLiveEntity(b)) return NO_HIT;
  if (!(sameLogicalClass(a, b) || a.classKey === null || b.classKey === null)) return NO_HIT;
  const evidence = new Set<string>();
  for (const alias of a.aliases) {
    if (alias === b.normalizedName) {
      evidence.add(`alias '${alias}' of entity ${a.id} equals canonical name of entity ${b.id}`);
    }
    for (const other of b.aliases) {
      if (alias === other) evidence.add(`alias '${alias}' shared by both entities`);
    }
  }
  for (const alias of b.aliases) {
    if (alias === a.normalizedName) {
      evidence.add(`alias '${alias}' of entity ${b.id} equals canonical name of entity ${a.id}`);
    }
  }
  if (evidence.size === 0) return NO_HIT;
  return { score: 0.95, evidence: [...evidence], negative: [] };
}

/**
 * Layer 3: identifier agreements are strong matches; normal-property agreement
 * alone never reaches high confidence (capped below the LLM band top); any
 * non-empty conflicting value subtracts score as negative evidence.
 * Threshold semantics: identifier agreement with zero identifier conflicts
 * starts at 0.97 (+0.005 per normal agreement, max 3); otherwise the base is
 * 0.5 + 0.1 per normal agreement capped at 0.8. Each normal conflict subtracts
 * 0.15 and each identifier conflict 0.3, so an identifier agreement plus one
 * normal conflict lands at 0.82 (still below exact/alias), and scores <= 0
 * produce no candidate.
 */
export function matchProperties(
  a: MatchEntitySnapshot,
  b: MatchEntitySnapshot,
  properties: ResolvedProperty[],
): LayerOutcome {
  if (!sameLogicalClass(a, b)) return NO_HIT;
  const evidence: string[] = [];
  const negative: string[] = [];
  let identifierAgreements = 0;
  let normalAgreements = 0;
  let identifierConflicts = 0;
  let normalConflicts = 0;
  for (const property of properties) {
    const va = a.properties[property.key];
    const vb = b.properties[property.key];
    if (isEmptyValue(va) || isEmptyValue(vb)) continue;
    if (canonicalJson(va) === canonicalJson(vb)) {
      if (property.isIdentifier) {
        identifierAgreements += 1;
        evidence.push(`identifier property '${property.key}' agrees`);
      } else {
        normalAgreements += 1;
        evidence.push(`property '${property.key}' agrees`);
      }
    } else if (property.isIdentifier) {
      identifierConflicts += 1;
      negative.push(`identifier property '${property.key}' conflicts`);
    } else {
      normalConflicts += 1;
      negative.push(`property '${property.key}' conflicts`);
    }
  }
  if (identifierAgreements + normalAgreements === 0) {
    return { score: null, evidence, negative };
  }
  let score: number;
  if (identifierAgreements > 0 && identifierConflicts === 0) {
    score = 0.97 + Math.min(normalAgreements, 3) * 0.005;
  } else {
    score = Math.min(0.5 + 0.1 * normalAgreements, 0.8);
  }
  score -= 0.15 * normalConflicts + 0.3 * identifierConflicts;
  return { score: roundScore(score), evidence, negative };
}

/** Pure cosine similarity; mismatched/zero vectors score 0. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Layer 4: name+description embedding cosine at or above the threshold. */
export function matchEmbedding(
  a: MatchEntitySnapshot,
  b: MatchEntitySnapshot,
  vectorA: number[] | undefined,
  vectorB: number[] | undefined,
  threshold: number,
): LayerOutcome {
  if (!sameLogicalClass(a, b)) return NO_HIT;
  if (vectorA === undefined || vectorB === undefined) return NO_HIT;
  const similarity = cosineSimilarity(vectorA, vectorB);
  if (similarity < threshold) {
    return {
      score: null,
      evidence: [`cosine ${similarity.toFixed(3)} below threshold ${threshold}`],
      negative: [],
    };
  }
  return {
    score: roundScore(similarity),
    evidence: [`name+description cosine ${similarity.toFixed(3)} >= ${threshold}`],
    negative: [],
  };
}

/**
 * Layer 5: weighted Jaccard over published neighbor sets. Excluded relation
 * types never contribute positively; types present on both sides are negative
 * evidence and deduct from the score.
 */
export function matchNeighbors(
  a: NeighborRef[],
  b: NeighborRef[],
  policies: Map<string, RelationMatchPolicy>,
  threshold: number,
): LayerOutcome {
  const key = (neighbor: NeighborRef) => `${neighbor.relationKey}:${neighbor.neighborId}`;
  const positiveA = new Map<string, number>();
  const positiveB = new Map<string, number>();
  const excludedA = new Set<string>();
  const excludedB = new Set<string>();
  for (const neighbor of a) {
    const policy = policies.get(neighbor.relationKey) ?? { weight: 1, excludes: false };
    if (policy.excludes) excludedA.add(neighbor.relationKey);
    else positiveA.set(key(neighbor), policy.weight);
  }
  for (const neighbor of b) {
    const policy = policies.get(neighbor.relationKey) ?? { weight: 1, excludes: false };
    if (policy.excludes) excludedB.add(neighbor.relationKey);
    else positiveB.set(key(neighbor), policy.weight);
  }
  let intersection = 0;
  const shared: string[] = [];
  for (const [k, weight] of positiveA) {
    if (positiveB.has(k)) {
      intersection += Math.min(weight, positiveB.get(k)!);
      shared.push(`shared neighbor '${k}'`);
    }
  }
  const union = new Map(positiveA);
  for (const [k, weight] of positiveB) {
    if (!union.has(k)) union.set(k, weight);
  }
  const total = [...union.values()].reduce((sum, weight) => sum + weight, 0);
  const jaccard = total === 0 ? 0 : intersection / total;
  const negative: string[] = [];
  let deduction = 0;
  for (const relationKey of new Set([...excludedA, ...excludedB])) {
    const bothSides = excludedA.has(relationKey) && excludedB.has(relationKey);
    negative.push(
      `excluded relation type '${relationKey}' present on ${bothSides ? "both entities" : "one entity"}`,
    );
    if (bothSides) deduction += 0.1;
  }
  const score = roundScore(Math.max(0, jaccard - deduction));
  if (total === 0 || score < threshold) {
    return { score: null, evidence: shared, negative };
  }
  return {
    score,
    evidence: [`weighted jaccard ${jaccard.toFixed(3)} >= ${threshold}`, ...shared],
    negative,
  };
}

export function inLlmBand(score: number): boolean {
  return score >= LLM_SCORE_MIN && score <= LLM_SCORE_MAX;
}

/** Layer 6 adjustment; deterministic given the structured judgment. */
export function applyLlmJudgment(preScore: number, judgment: LlmJudgment): number {
  if (judgment.decision === "same") {
    return roundScore(Math.min(0.99, preScore + 0.1 * judgment.confidence));
  }
  if (judgment.decision === "different") {
    return roundScore(preScore * (1 - judgment.confidence));
  }
  return roundScore(preScore);
}

/** Cascade winner: highest score, ties resolved by the lower layer number. */
export function bestLayer(layers: LayerResult[]): { method: ResolutionMethod; score: number } | undefined {
  let best: LayerResult | undefined;
  for (const layer of layers) {
    if (layer.score === null || layer.score <= 0) continue;
    if (
      best === undefined ||
      layer.score > best.score! ||
      (layer.score === best.score && layer.layer < best.layer)
    ) {
      best = layer;
    }
  }
  return best === undefined ? undefined : { method: best.method, score: best.score! };
}

/** Stable JSON with recursively sorted object keys; arrays keep their order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, sortKeys(v)]);
    return Object.fromEntries(entries);
  }
  return value;
}

export interface MatchHashInput {
  entities: [MatchEntitySnapshot, MatchEntitySnapshot];
  ontologyContentHash: string | null;
  thresholds: { embedding: number; neighbor: number };
  /** Vectors actually used by layer 4, when it ran with data. */
  embeddings?: [number[], number[]] | null;
  /** Profile/prompt identity, only when the LLM layer ran successfully. */
  llm?: { modelProfileId: Id | null; promptVersion: string } | null;
}

/**
 * Reproducible snapshot hash: same entity/ontology inputs + matcher version
 * (and LLM profile/prompt when it ran) always produce the same digest.
 */
export function matchInputHash(input: MatchHashInput): string {
  const payload = {
    matcher_version: MATCHER_VERSION,
    entities: [...input.entities].sort((a, b) => a.id - b.id).map(hashSnapshot),
    ontology_content_hash: input.ontologyContentHash,
    thresholds: input.thresholds,
    embeddings: input.embeddings ?? null,
    llm: input.llm ?? null,
  };
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

function hashSnapshot(entity: MatchEntitySnapshot): Record<string, unknown> {
  return {
    id: entity.id,
    class_id: entity.classId,
    class_key: entity.classKey,
    canonical_name: entity.canonicalName,
    normalized_name: entity.normalizedName,
    aliases: [...entity.aliases].sort(),
    properties: entity.properties,
    status: entity.status,
    description: entity.description,
  };
}

/** JSONB wire shape (snake_case) stored in `resolution_candidates.explanation`. */
export function encodeExplanation(explanation: CandidateExplanation): Record<string, unknown> {
  return {
    schema_version: explanation.schemaVersion,
    method: explanation.method,
    score: explanation.score,
    layers: explanation.layers.map((layer) => ({
      layer: layer.layer,
      method: layer.method,
      score: layer.score,
      evidence: layer.evidence,
      ...(layer.skippedReason === undefined ? {} : { skipped_reason: layer.skippedReason }),
    })),
    negative_evidence: explanation.negativeEvidence,
    llm:
      explanation.llm === null
        ? null
        : {
            decision: explanation.llm.decision,
            confidence: explanation.llm.confidence,
            supporting_evidence: explanation.llm.supportingEvidence,
            contradicting_evidence: explanation.llm.contradictingEvidence,
            reason: explanation.llm.reason,
          },
    degraded: explanation.degraded,
  };
}

/** Read-side guard for stored JSONB; legacy/malformed rows degrade to null. */
export function decodeExplanation(raw: unknown): CandidateExplanation | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.schema_version !== "number" ||
    typeof value.method !== "string" ||
    typeof value.score !== "number" ||
    !Array.isArray(value.layers) ||
    !Array.isArray(value.negative_evidence) ||
    !Array.isArray(value.degraded)
  ) {
    return null;
  }
  const layers: LayerResult[] = [];
  for (const item of value.layers) {
    if (typeof item !== "object" || item === null) return null;
    const layer = item as Record<string, unknown>;
    if (
      typeof layer.layer !== "number" ||
      typeof layer.method !== "string" ||
      !Array.isArray(layer.evidence)
    ) {
      return null;
    }
    layers.push({
      layer: layer.layer,
      method: layer.method as ResolutionMethod,
      score: typeof layer.score === "number" ? layer.score : null,
      evidence: layer.evidence.filter((entry): entry is string => typeof entry === "string"),
      ...(typeof layer.skipped_reason === "string" ? { skippedReason: layer.skipped_reason } : {}),
    });
  }
  return {
    schemaVersion: value.schema_version,
    method: value.method as ResolutionMethod,
    score: value.score,
    layers,
    negativeEvidence: value.negative_evidence.filter((entry): entry is string => typeof entry === "string"),
    llm: decodeLlm(value.llm),
    degraded: value.degraded.filter((entry): entry is string => typeof entry === "string"),
    // Governance columns live outside the JSONB; reads fill them from the row.
    matchInputHash: "",
    matcherVersion: MATCHER_VERSION,
    modelProfileId: null,
    promptVersion: null,
  };
}

function decodeLlm(raw: unknown): LlmJudgment | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (
    (value.decision !== "same" && value.decision !== "different" && value.decision !== "uncertain") ||
    typeof value.confidence !== "number" ||
    !Array.isArray(value.supporting_evidence) ||
    !Array.isArray(value.contradicting_evidence) ||
    typeof value.reason !== "string"
  ) {
    return null;
  }
  return {
    decision: value.decision,
    confidence: value.confidence,
    supportingEvidence: value.supporting_evidence.filter((entry): entry is string => typeof entry === "string"),
    contradictingEvidence: value.contradicting_evidence.filter((entry): entry is string => typeof entry === "string"),
    reason: value.reason,
  };
}

export type CandidateUpsertOutcome = "created" | "updated" | "skipped";

/**
 * Repeat-hit rule: replace on a higher score, or an equal score with a higher
 * layer (lower number); rejected rows only revive with explicit force.
 * Accepted rows keep their human decision and explanation untouched.
 */
export function decideCandidateUpsert(
  existing: { score: number; method: string; status: string } | undefined,
  next: { score: number; method: string },
  force: boolean,
): CandidateUpsertOutcome {
  if (existing === undefined) return "created";
  if (existing.status === "accepted") return "skipped";
  if (existing.status === "rejected") return force ? "updated" : "skipped";
  const oldScore = roundScore(existing.score);
  const newScore = roundScore(next.score);
  if (newScore > oldScore) return "updated";
  if (newScore === oldScore && methodLayer(next.method) < methodLayer(existing.method)) {
    return "updated";
  }
  return "skipped";
}
