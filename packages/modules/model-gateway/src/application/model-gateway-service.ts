import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  assertProfileDimensions,
  checkQuota,
  isAllowedSecretRef,
  type ModelProfile,
  type ModelProvider,
  type ModelScene,
} from "../domain/model.js";
import type {
  ChatMessage,
  ChatResult,
  ChatStreamChunk,
  ModelDriver,
  ModelRepository,
  RankedDocument,
  SecretCipher,
  ToolChatMessage,
  ToolChatResult,
  ToolSpec,
} from "./ports.js";
import type { UsageService } from "./usage-service.js";

export interface ModelGatewayOptions {
  repository: ModelRepository;
  driver: ModelDriver;
  usage: UsageService;
  secrets?: Record<string, string | undefined>;
  /** Decrypts provider keys stored by the admin API. */
  cipher?: SecretCipher;
  maxBatch?: number;
  now?: () => Date;
}

export interface ChatRequest {
  orgId: Id;
  scene: ModelScene;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  enableThinking?: boolean;
}

export interface ToolChatRequest {
  orgId: Id;
  scene: ModelScene;
  systemPrompt: string;
  messages: ToolChatMessage[];
  tools: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface EmbedRequest {
  orgId: Id;
  profileId: Id;
  texts: string[];
}

export interface RerankRequest {
  orgId: Id;
  profileId: Id;
  query: string;
  documents: string[];
  topN: number;
}

export interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export class ModelGatewayService {
  private readonly maxBatch: number;
  private readonly now: () => Date;
  /** shortcut: per-process bucket; multi-replica deployments need a shared store. */
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private readonly options: ModelGatewayOptions) {
    this.maxBatch = options.maxBatch ?? 64;
    this.now = options.now ?? (() => new Date());
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    const profile = await this.primaryOf(request.orgId, request.scene);
    await this.assertWithinQuota(request.orgId, request.scene);
    return this.chatWith(profile, request, false);
  }

  /**
   * Streams a chat completion. Fallback is allowed only before the first
   * token, so a half answer never comes from two different profiles.
   */
  async *chatStream(
    request: ChatRequest & { signal?: AbortSignal },
  ): AsyncGenerator<ChatStreamChunk> {
    const profile = await this.primaryOf(request.orgId, request.scene);
    await this.assertWithinQuota(request.orgId, request.scene);
    yield* this.streamWith(profile, request, false);
  }

  /** Tool-calling chat used by agent loops; same profile, quota and fallback rules as `chat`. */
  async chatTools(request: ToolChatRequest): Promise<ToolChatResult> {
    const profile = await this.primaryOf(request.orgId, request.scene);
    await this.assertWithinQuota(request.orgId, request.scene);
    return this.chatToolsWith(profile, request, false);
  }

  /** Public lookup for callers that own the surrounding workflow (indexing, retrieval). */
  async primaryProfile(orgId: Id, scene: ModelScene): Promise<ModelProfile | undefined> {
    return this.options.repository.primaryProfile(orgId, scene);
  }

  async profile(orgId: Id, profileId: Id): Promise<ModelProfile | undefined> {
    return this.options.repository.getProfileById(orgId, profileId);
  }

  async embed(request: EmbedRequest): Promise<{
    /** Aligned with request.texts; null marks a row that failed. */
    vectors: Array<number[] | null>;
    failedIndices: number[];
  }> {
    if (request.texts.length === 0) {
      return { vectors: [], failedIndices: [] };
    }
    const profile = await this.profileOf(request.orgId, request.profileId, "embedding");
    assertProfileDimensions(profile);
    await this.assertWithinQuota(request.orgId, "embedding");

    const vectors = new Array<number[] | undefined>(request.texts.length);
    const failed = new Set<number>();
    const started = Date.now();

    for (let offset = 0; offset < request.texts.length; offset += this.maxBatch) {
      const batch = request.texts.slice(offset, offset + this.maxBatch);
      try {
        const result = await this.callEmbed(profile, batch);
        result.forEach((vector, index) => {
          vectors[offset + index] = vector;
        });
      } catch {
        for (let index = 0; index < batch.length; index += 1) {
          try {
            const [vector] = await this.callEmbed(profile, [batch[index]!]);
            vectors[offset + index] = vector;
          } catch {
            failed.add(offset + index);
          }
        }
      }
    }

    for (const vector of vectors) {
      if (vector !== undefined && vector.length !== profile.dimensions) {
        await this.options.usage.recordCall(profile, {
          tokensIn: 0,
          tokensOut: 0,
          latencyMs: Date.now() - started,
          status: "failed",
          fallback: false,
          error: "dimension mismatch",
        });
        throw new AppError(
          "embedding_dimension_mismatch",
          400,
          `embedding_dimension_mismatch: expected ${profile.dimensions}, got ${vector.length}`,
          { expected: profile.dimensions, actual: vector.length },
        );
      }
    }

    await this.options.usage.recordCall(profile, {
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: Date.now() - started,
      status: failed.size === request.texts.length ? "failed" : "succeeded",
      fallback: false,
      ...(failed.size === 0 ? {} : { error: `failed indices: ${[...failed].join(",")}` }),
    });

    return {
      vectors: Array.from(vectors, (vector) => vector ?? null),
      failedIndices: [...failed].sort((a, b) => a - b),
    };
  }

  async rerank(request: RerankRequest): Promise<RankedDocument[]> {
    const profile = await this.profileOf(request.orgId, request.profileId, "rerank");
    await this.assertWithinQuota(request.orgId, "rerank");
    const started = Date.now();
    try {
      const results = await this.callRerank(profile, request);
      await this.options.usage.recordCall(profile, {
        tokensIn: 0,
        tokensOut: 0,
        latencyMs: Date.now() - started,
        status: "succeeded",
        fallback: false,
      });
      return results;
    } catch (error) {
      await this.options.usage.recordCall(profile, {
        tokensIn: 0,
        tokensOut: 0,
        latencyMs: Date.now() - started,
        status: "failed",
        fallback: false,
        error: messageOf(error),
      });
      throw toModelError(error);
    }
  }

  /** Connectivity check for the admin API; failures are reported, not thrown. */
  async probe(orgId: Id, publicId: string): Promise<ProbeResult> {
    const profile = await this.options.repository.getProfile(orgId, publicId);
    if (profile === undefined) {
      throw new AppError("not_found", 404, "model_profile_not_found");
    }
    const started = Date.now();
    let error = "";
    try {
      if (profile.scene === "embedding") {
        await this.callEmbed(profile, ["ping"]);
      } else if (profile.scene === "rerank") {
        await this.callRerank(profile, { query: "ping", documents: ["ping"], topN: 1 });
      } else {
        await this.callChat(profile, {
          messages: [{ role: "user", content: "ping" }],
          maxTokens: 8,
        });
      }
    } catch (failure) {
      error = messageOf(failure);
    }
    const ok = error === "";
    await this.options.usage.recordCall(profile, {
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: Date.now() - started,
      status: ok ? "succeeded" : "failed",
      fallback: false,
      ...(ok ? {} : { error }),
    });
    return { ok, latencyMs: Date.now() - started, ...(ok ? {} : { error }) };
  }

  /** One-shot connectivity check for an unsaved provider draft. */
  async probeDraft(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
  }): Promise<ProbeResult> {
    const started = Date.now();
    let error = "";
    try {
      await this.options.driver.chat({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        model: input.model,
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 8,
      });
    } catch (failure) {
      error = messageOf(failure);
    }
    const ok = error === "";
    return { ok, latencyMs: Date.now() - started, ...(ok ? {} : { error }) };
  }

  private async chatWith(
    profile: ModelProfile,
    request: ChatRequest,
    fallback: boolean,
  ): Promise<ChatResult> {
    const started = Date.now();
    try {
      const result = await this.callChat(profile, {
        messages: request.messages,
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
        ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
        ...(request.enableThinking === undefined ? {} : { enableThinking: request.enableThinking }),
      });
      await this.options.usage.recordCall(profile, {
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        latencyMs: Date.now() - started,
        status: "succeeded",
        fallback,
      });
      return result;
    } catch (error) {
      await this.options.usage.recordCall(profile, {
        tokensIn: 0,
        tokensOut: 0,
        latencyMs: Date.now() - started,
        status: "failed",
        fallback,
        error: messageOf(error),
      });
      if (!fallback && profile.fallbackProfileId !== null) {
        const next = await this.options.repository.getProfileById(
          request.orgId,
          profile.fallbackProfileId,
        );
        if (next !== undefined && next.status === "active") {
          return this.chatWith(next, request, true);
        }
      }
      throw toModelError(error);
    }
  }

  private async chatToolsWith(
    profile: ModelProfile,
    request: ToolChatRequest,
    fallback: boolean,
  ): Promise<ToolChatResult> {
    const started = Date.now();
    try {
      const result = await this.callChatTools(profile, request);
      await this.options.usage.recordCall(profile, {
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        latencyMs: Date.now() - started,
        status: "succeeded",
        fallback,
      });
      return result;
    } catch (error) {
      await this.options.usage.recordCall(profile, {
        tokensIn: 0,
        tokensOut: 0,
        latencyMs: Date.now() - started,
        status: "failed",
        fallback,
        error: messageOf(error),
      });
      if (!fallback && profile.fallbackProfileId !== null) {
        const next = await this.options.repository.getProfileById(
          request.orgId,
          profile.fallbackProfileId,
        );
        if (next !== undefined && next.status === "active") {
          return this.chatToolsWith(next, request, true);
        }
      }
      throw toModelError(error);
    }
  }

  private async *streamWith(
    profile: ModelProfile,
    request: ChatRequest & { signal?: AbortSignal },
    fallback: boolean,
  ): AsyncGenerator<ChatStreamChunk> {
    const started = Date.now();
    let emitted = false;
    let tokensOut = 0;
    try {
      for await (const chunk of this.streamOf(profile, request)) {
        if (chunk.delta !== "") {
          emitted = true;
        }
        if (chunk.tokensOut !== null) {
          tokensOut = chunk.tokensOut;
        }
        yield chunk;
      }
      // shortcut: stream usage rarely reports prompt tokens, so tokensIn is 0
      // and cost is understated until providers return usage in the stream.
      await this.options.usage.recordCall(profile, {
        tokensIn: 0,
        tokensOut,
        latencyMs: Date.now() - started,
        status: "succeeded",
        fallback,
      });
    } catch (error) {
      await this.options.usage.recordCall(profile, {
        tokensIn: 0,
        tokensOut,
        latencyMs: Date.now() - started,
        status: "failed",
        fallback,
        error: messageOf(error),
      });
      if (!fallback && !emitted && profile.fallbackProfileId !== null) {
        const next = await this.options.repository.getProfileById(
          request.orgId,
          profile.fallbackProfileId,
        );
        if (next !== undefined && next.status === "active") {
          yield* this.streamWith(next, request, true);
          return;
        }
      }
      throw toModelError(error);
    }
  }

  private async *streamOf(
    profile: ModelProfile,
    input: {
      messages: ChatMessage[];
      temperature?: number;
      maxTokens?: number;
      enableThinking?: boolean;
      signal?: AbortSignal;
    },
  ): AsyncGenerator<ChatStreamChunk> {
    const { baseUrl, apiKey } = await this.connectionOf(profile);
    yield* this.options.driver.chatStream({
      baseUrl,
      apiKey,
      model: profile.model,
      messages: input.messages,
      settings: profile.settings,
      ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
      ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
      ...(input.enableThinking === undefined ? {} : { enableThinking: input.enableThinking }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  }

  private async callChat(
    profile: ModelProfile,
    input: {
      messages: ChatMessage[];
      temperature?: number;
      maxTokens?: number;
      enableThinking?: boolean;
    },
  ): Promise<ChatResult> {
    const { baseUrl, apiKey } = await this.connectionOf(profile);
    return this.options.driver.chat({
      baseUrl,
      apiKey,
      model: profile.model,
      messages: input.messages,
      settings: profile.settings,
      ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
      ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
      ...(input.enableThinking === undefined ? {} : { enableThinking: input.enableThinking }),
    });
  }

  private async callChatTools(
    profile: ModelProfile,
    request: ToolChatRequest,
  ): Promise<ToolChatResult> {
    const driver = this.options.driver;
    const chatTools = driver.chatTools;
    if (chatTools === undefined) {
      throw new AppError("model_tool_calling_unavailable", 501, "model_tool_calling_not_configured");
    }
    const { baseUrl, apiKey } = await this.connectionOf(profile);
    return chatTools.call(driver, {
      baseUrl,
      apiKey,
      model: profile.model,
      messages: [
        { role: "system", content: request.systemPrompt },
        ...request.messages.map((message) => ({ ...message })),
      ],
      tools: request.tools,
      settings: profile.settings,
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
  }

  private async callEmbed(profile: ModelProfile, texts: string[]): Promise<number[][]> {
    const { baseUrl, apiKey } = await this.connectionOf(profile);
    return this.options.driver.embed({ baseUrl, apiKey, model: profile.model, texts });
  }

  private async callRerank(
    profile: ModelProfile,
    input: { query: string; documents: string[]; topN: number },
  ): Promise<RankedDocument[]> {
    const { baseUrl, apiKey } = await this.connectionOf(profile);
    return this.options.driver.rerank({
      baseUrl,
      apiKey,
      model: profile.model,
      query: input.query,
      documents: input.documents,
      topN: input.topN,
    });
  }

  private async connectionOf(
    profile: ModelProfile,
  ): Promise<{ baseUrl: string; apiKey: string }> {
    const provider = await this.options.repository.getProviderById(profile.orgId, profile.providerId);
    if (provider === undefined) {
      throw new AppError("model_provider_missing", 503, "model_provider_not_found");
    }
    return { baseUrl: provider.baseUrl, apiKey: this.keyOf(provider) };
  }

  private keyOf(provider: ModelProvider): string {
    if (provider.apiKeyCiphertext === "") {
      return this.secretOf(provider.secretRef);
    }
    const cipher = this.options.cipher;
    if (cipher === undefined) {
      throw new AppError(
        "model_encryption_key_missing",
        400,
        "model_encryption_key_not_configured",
      );
    }
    try {
      return cipher.decrypt(provider.apiKeyCiphertext);
    } catch {
      throw new AppError(
        "model_secret_decrypt_failed",
        500,
        "model_secret_decrypt_failed",
      );
    }
  }

  private secretOf(secretRef: string): string {
    if (secretRef === "") {
      return "";
    }
    if (!isAllowedSecretRef(secretRef)) {
      throw new AppError("model_secret_ref_invalid", 400, "model_secret_ref_must_start_with_MODEL_", {
        secret_ref: secretRef,
      });
    }
    const secrets = this.options.secrets ?? process.env;
    const value = secrets[secretRef];
    if (value === undefined || value === "") {
      // Only the variable name is reported; the value never exists here.
      throw new AppError("model_secret_missing", 400, "model_secret_not_configured", {
        secret_ref: secretRef,
      });
    }
    return value;
  }

  private async primaryOf(orgId: Id, scene: ModelScene): Promise<ModelProfile> {
    const profile = await this.options.repository.primaryProfile(orgId, scene);
    if (profile === undefined) {
      throw new AppError("model_not_configured", 503, "model_not_configured", { scene });
    }
    return profile;
  }

  private async profileOf(
    orgId: Id,
    id: Id,
    scene: ModelScene,
  ): Promise<ModelProfile> {
    const profile = await this.options.repository.getProfileById(orgId, id);
    if (profile === undefined || profile.status !== "active") {
      throw new AppError("model_profile_not_found", 404, "model_profile_not_found");
    }
    if (profile.scene !== scene) {
      throw new AppError("model_profile_scene_mismatch", 400, "model_profile_scene_mismatch");
    }
    return profile;
  }

  private async assertWithinQuota(orgId: Id, scene: ModelScene): Promise<void> {
    const quota = await this.options.repository.getQuota(orgId, scene);
    if (quota === undefined || !quota.enabled) {
      return;
    }
    if (quota.requestsPerMinute !== null) {
      this.consume(orgId, scene, quota.requestsPerMinute);
    }
    const usage = await this.options.repository.sceneUsage(orgId, scene, this.options.usage.period());
    const check = checkQuota(quota, usage);
    if (check.exceeded) {
      throw new AppError("quota_exceeded", 429, `monthly_${check.reason}_quota_exceeded`, {
        retry_after: secondsUntilNextMonth(this.now()),
        reason: check.reason,
      });
    }
  }

  private consume(orgId: Id, scene: ModelScene, perMinute: number): void {
    const key = `${orgId}:${scene}`;
    const now = this.now().getTime();
    const bucket = this.buckets.get(key) ?? { tokens: perMinute, at: now };
    const refillPerMs = perMinute / 60_000;
    const tokens = Math.min(perMinute, bucket.tokens + (now - bucket.at) * refillPerMs);
    if (tokens < 1) {
      this.buckets.set(key, { tokens, at: now });
      throw new AppError("rate_limited", 429, "rate_limited", {
        retry_after: Math.max(1, Math.ceil(1 / refillPerMs / 1_000)),
      });
    }
    this.buckets.set(key, { tokens: tokens - 1, at: now });
  }
}

function secondsUntilNextMonth(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1_000));
}

function toModelError(error: unknown): Error {
  if (error instanceof AppError) {
    return error;
  }
  return new AppError("model_call_failed", 502, messageOf(error));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
