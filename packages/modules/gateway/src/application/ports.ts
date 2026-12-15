import type { Id } from "@corekg/shared";
import type { GatewayBucket } from "../domain/quota.js";

export interface RateDecision {
  allowed: boolean;
  /** Seconds until the current window resets; 0 when allowed. */
  retryAfterSeconds: number;
  count: number;
}

export interface QuotaDecision {
  allowed: boolean;
  used: number;
}

export interface ConsumeRateInput {
  orgId: Id;
  apiKeyId: Id;
  bucket: GatewayBucket;
  limit: number;
  windowMs: number;
  now: Date;
}

export interface ConsumeQuotaInput {
  orgId: Id;
  period: string;
  now: Date;
}

export interface NewApiCall {
  orgId: Id;
  namespaceId: Id;
  /** @deprecated use namespaceId */
  spaceId?: Id;
  apiKeyId: Id;
  method: string;
  path: string;
  status: number;
  latencyMs: number;
  traceId: string;
}

export interface GatewayRepository {
  consumeRate(input: ConsumeRateInput): Promise<RateDecision>;
  /** A missing quota row means unlimited. */
  consumeQuota(input: ConsumeQuotaInput): Promise<QuotaDecision>;
  recordCall(input: NewApiCall): Promise<void>;
}

/**
 * Maps a V2 numeric id to the V3 internal id, in either direction. V2 `forest`
 * ids map to V3 namespace ids; other legacy types resolve their own targets.
 */
export interface LegacyMappingRepository {
  findLegacyId(legacyType: string, legacyId: string, orgId?: Id): Promise<Id | undefined>;
  findLegacyIdOf(legacyType: string, orgId: Id, newId: Id): Promise<string | undefined>;
  saveLegacyId(legacyType: string, legacyId: string, newId: Id, orgId: Id): Promise<void>;
}
