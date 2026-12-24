import type { Id } from "@corekg/shared";

export const MODEL_SCENES = ["qa", "embedding", "rerank", "extraction"] as const;
export type ModelScene = (typeof MODEL_SCENES)[number];

export const PROVIDER_TYPES = ["openai_compatible", "cohere", "jina", "custom"] as const;
export type ModelProviderType = (typeof PROVIDER_TYPES)[number];

export type ModelStatus = "active" | "disabled";

export interface ModelCapabilities {
  input: string[];
  output: string[];
}

export type ModelSettings = Record<string, unknown>;

export function defaultModelCapabilities(): ModelCapabilities {
  return { input: ["text"], output: ["text"] };
}

export interface ModelProvider {
  id: Id;
  publicId: string;
  orgId: Id;
  type: ModelProviderType;
  name: string;
  /** Adapter package identifier, e.g. `aisdk:@ai-sdk/openai-compatible`. */
  package: string;
  baseUrl: string;
  /** Non-secret provider extensions; baseURL/apiKey stay in dedicated columns. */
  settings: ModelSettings;
  /** Environment variable name; the key itself never reaches the database. */
  secretRef: string;
  /** AES-GCM ciphertext set from the admin API; empty when secretRef is used. */
  apiKeyCiphertext: string;
  status: ModelStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface ModelProfile {
  id: Id;
  publicId: string;
  orgId: Id;
  providerId: Id;
  scene: ModelScene;
  model: string;
  /** Display name; falls back to `model` in the UI when empty. */
  name: string;
  capabilities: ModelCapabilities;
  /** Sampling defaults forwarded to the upstream driver. */
  settings: ModelSettings;
  dimensions: number | null;
  normalization: string;
  distanceMetric: "cosine" | "l2" | "ip";
  /** Bumped when a scene switches to a different model. */
  version: number;
  priceInPer1k: number;
  priceOutPer1k: number;
  fallbackProfileId: Id | null;
  isPrimary: boolean;
  status: ModelStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface ModelCall {
  id: Id;
  orgId: Id;
  profileId: Id;
  scene: ModelScene;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  status: "succeeded" | "failed";
  fallback: boolean;
  error: string;
  cost: number;
  traceId: string;
  createdAt: Date;
}

export interface ModelUsage {
  orgId: Id;
  profileId: Id;
  periodStart: string;
  calls: number;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  updatedAt: Date;
}

export interface ModelQuota {
  orgId: Id;
  scene: ModelScene;
  monthlyTokens: number | null;
  monthlyCost: number | null;
  requestsPerMinute: number | null;
  enabled: boolean;
  updatedAt: Date;
}

/** Embedding profiles must declare their vector width before any vector is written. */
export function assertProfileDimensions(profile: {
  scene: ModelScene;
  dimensions: number | null;
}): void {
  if (
    profile.scene === "embedding" &&
    (profile.dimensions === null || profile.dimensions <= 0)
  ) {
    throw new Error("embedding profiles require positive dimensions");
  }
}

export function costOf(
  profile: { priceInPer1k: number; priceOutPer1k: number },
  tokensIn: number,
  tokensOut: number,
): number {
  const cost = (tokensIn / 1_000) * profile.priceInPer1k + (tokensOut / 1_000) * profile.priceOutPer1k;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/** Monthly usage key in UTC, e.g. 2026-12-01. */
export function periodStart(date: Date): string {
  const month = `${date.getUTCMonth() + 1}`.padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-01`;
}

export interface QuotaLimits {
  monthlyTokens: number | null;
  monthlyCost: number | null;
  requestsPerMinute: number | null;
}

export interface UsageTotals {
  tokensIn: number;
  tokensOut: number;
  cost: number;
}

export type QuotaCheck = { exceeded: true; reason: "tokens" | "cost" } | { exceeded: false };

/** Null limits mean unlimited; zero means no budget left. */
export function checkQuota(limits: QuotaLimits, usage: UsageTotals): QuotaCheck {
  if (limits.monthlyTokens !== null && usage.tokensIn + usage.tokensOut >= limits.monthlyTokens) {
    return { exceeded: true, reason: "tokens" };
  }
  if (limits.monthlyCost !== null && usage.cost >= limits.monthlyCost) {
    return { exceeded: true, reason: "cost" };
  }
  return { exceeded: false };
}

/**
 * Only names under MODEL_ may be resolved from the process environment, so an
 * admin cannot turn `secret_ref` into an arbitrary secret exfiltration.
 */
export const SECRET_REF_PATTERN = /^MODEL_[A-Z0-9_]+$/;

export function isAllowedSecretRef(value: string): boolean {
  return value === "" || SECRET_REF_PATTERN.test(value);
}

