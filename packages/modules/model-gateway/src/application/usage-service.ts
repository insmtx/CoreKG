import { getRequestContext } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { costOf, periodStart } from "../domain/model.js";
import type { ModelProfile, ModelScene, ModelUsage, UsageTotals } from "../domain/model.js";
import type { ModelRepository, NewModelCall } from "./ports.js";

export interface RecordCallInput {
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  status: "succeeded" | "failed";
  fallback: boolean;
  error?: string;
}

export interface UsageServiceOptions {
  repository: ModelRepository;
  flushIntervalMs?: number;
  bufferLimit?: number;
  now?: () => Date;
  onError?: (error: Error) => void;
}

/**
 * Writes `model_calls` in batches and keeps `model_usage` exact with an atomic
 * upsert. A full buffer drops rows instead of blocking the model call.
 */
export class UsageService {
  private readonly flushIntervalMs: number;
  private readonly bufferLimit: number;
  private readonly now: () => Date;
  private calls: NewModelCall[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: UsageServiceOptions) {
    this.flushIntervalMs = options.flushIntervalMs ?? 1_000;
    this.bufferLimit = options.bufferLimit ?? 1_000;
    this.now = options.now ?? (() => new Date());
  }

  async recordCall(profile: ModelProfile, input: RecordCallInput): Promise<void> {
    const cost =
      input.status === "succeeded" ? costOf(profile, input.tokensIn, input.tokensOut) : 0;
    this.calls.push({
      orgId: profile.orgId,
      profileId: profile.id,
      model: profile.model,
      scene: profile.scene,
      tokensIn: input.tokensIn,
      tokensOut: input.tokensOut,
      latencyMs: input.latencyMs,
      status: input.status,
      fallback: input.fallback,
      error: input.error ?? "",
      cost,
      traceId: getRequestContext()?.traceId ?? "",
    });

    if (input.status === "succeeded") {
      try {
        await this.options.repository.addUsage(profile.orgId, profile.id, this.period(), {
          calls: 1,
          tokensIn: input.tokensIn,
          tokensOut: input.tokensOut,
          cost,
        });
      } catch (error) {
        this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    }

    if (this.calls.length >= this.bufferLimit) {
      await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.calls.length === 0) {
      return;
    }
    const calls = this.calls;
    this.calls = [];
    try {
      await this.options.repository.recordCalls(calls);
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  start(): void {
    if (this.timer !== undefined) {
      return;
    }
    this.timer = setInterval(() => {
      void this.flush();
    }, this.flushIntervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.flush();
  }

  period(): string {
    return periodStart(this.now());
  }

  async usage(from: string, to: string, orgId: Id): Promise<ModelUsage[]> {
    return this.options.repository.usageRange(orgId, from, to);
  }

  async sceneUsage(orgId: Id, scene: ModelScene): Promise<UsageTotals> {
    return this.options.repository.sceneUsage(orgId, scene, this.period());
  }
}
