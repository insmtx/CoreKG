import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { quotaPeriod, type GatewayBucket } from "../domain/quota.js";
import type { GatewayRepository, NewApiCall } from "./ports.js";

export interface GatewayServiceOptions {
  repository: GatewayRepository;
  /** Requests allowed per key per bucket in one window. */
  rateLimit: number;
  windowSeconds: number;
}

export interface CheckApiKeyInput {
  orgId: Id;
  apiKeyId: Id;
  bucket: GatewayBucket;
  now?: Date;
}

/** Enforces the key's rate and daily quota before the handler runs. */
export class GatewayService {
  constructor(private readonly options: GatewayServiceOptions) {}

  async checkApiKey(input: CheckApiKeyInput): Promise<void> {
    const now = input.now ?? new Date();
    const rate = await this.options.repository.consumeRate({
      orgId: input.orgId,
      apiKeyId: input.apiKeyId,
      bucket: input.bucket,
      limit: this.options.rateLimit,
      windowMs: this.options.windowSeconds * 1000,
      now,
    });
    if (!rate.allowed) {
      throw new AppError("rate_limited", 429, "rate_limited", {
        retry_after: rate.retryAfterSeconds,
      });
    }

    const quota = await this.options.repository.consumeQuota({
      orgId: input.orgId,
      period: quotaPeriod(now),
      now,
    });
    if (!quota.allowed) {
      const midnight = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + 1,
      );
      throw new AppError("quota_exceeded", 429, "daily_quota_exceeded", {
        retry_after: Math.max(1, Math.ceil((midnight - now.getTime()) / 1000)),
      });
    }
  }

  recordCall(input: NewApiCall): Promise<void> {
    return this.options.repository.recordCall({
      ...input,
      path: input.path.length > 256 ? input.path.slice(0, 256) : input.path,
    });
  }
}
