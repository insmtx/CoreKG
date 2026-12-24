import { describe, expect, it } from "vitest";
import type { Id } from "@corekg/shared";
import {
  ModelGatewayService,
  UsageService,
  type ModelDriver,
  type ModelProfile,
  type ModelProvider,
  type ModelQuota,
  type ModelRepository,
  type ModelScene,
  type ModelUsage,
  type NewModelCall,
  type ToolChatMessage,
  type ToolChatResult,
  type ToolSpec,
  type UsageTotals,
} from "../src/index.js";

interface UsageRow {
  orgId: Id;
  profileId: Id;
  period: string;
  delta: UsageTotals & { calls: number };
}

class FakeModelRepository implements ModelRepository {
  providers: ModelProvider[] = [];
  profiles: ModelProfile[] = [];
  calls: NewModelCall[] = [];
  usage: UsageRow[] = [];
  quotas: ModelQuota[] = [];

  async listProviders(): Promise<ModelProvider[]> {
    return this.providers;
  }

  async getProvider(): Promise<ModelProvider | undefined> {
    return undefined;
  }

  async getProviderById(orgId: Id, id: Id): Promise<ModelProvider | undefined> {
    return this.providers.find((provider) => provider.orgId === orgId && provider.id === id);
  }

  async createProvider(): Promise<ModelProvider> {
    throw new Error("not used");
  }

  async updateProvider(): Promise<ModelProvider> {
    throw new Error("not used");
  }

  async deleteProvider(): Promise<boolean> {
    throw new Error("not used");
  }

  async listProfiles(): Promise<ModelProfile[]> {
    return this.profiles;
  }

  async getProfile(): Promise<ModelProfile | undefined> {
    return undefined;
  }

  async getProfileById(orgId: Id, id: Id): Promise<ModelProfile | undefined> {
    return this.profiles.find((profile) => profile.orgId === orgId && profile.id === id);
  }

  async primaryProfile(orgId: Id, scene: ModelScene): Promise<ModelProfile | undefined> {
    return this.profiles.find(
      (profile) =>
        profile.orgId === orgId &&
        profile.scene === scene &&
        profile.isPrimary &&
        profile.status === "active",
    );
  }

  async createProfile(): Promise<ModelProfile> {
    throw new Error("not used");
  }

  async updateProfile(): Promise<ModelProfile> {
    throw new Error("not used");
  }

  async deleteProfile(): Promise<boolean> {
    throw new Error("not used");
  }

  async recordCalls(calls: readonly NewModelCall[]): Promise<void> {
    this.calls.push(...calls);
  }

  async addUsage(
    orgId: Id,
    profileId: Id,
    period: string,
    delta: UsageTotals & { calls: number },
  ): Promise<void> {
    this.usage.push({ orgId, profileId, period, delta });
  }

  async usageFor(orgId: Id, profileId: Id, period: string): Promise<UsageTotals> {
    return this.sumUsage(orgId, period, (row) => row.profileId === profileId);
  }

  async sceneUsage(orgId: Id, scene: ModelScene, period: string): Promise<UsageTotals> {
    return this.sumUsage(orgId, period, (row) => {
      const profile = this.profiles.find((item) => item.id === row.profileId);
      return profile?.scene === scene;
    });
  }

  async usageRange(): Promise<ModelUsage[]> {
    return [];
  }

  async getQuota(orgId: Id, scene: ModelScene): Promise<ModelQuota | undefined> {
    return this.quotas.find((quota) => quota.orgId === orgId && quota.scene === scene);
  }

  async listQuotas(): Promise<ModelQuota[]> {
    return this.quotas;
  }

  async setQuota(
    orgId: Id,
    scene: ModelScene,
    limits: {
      monthlyTokens: number | null;
      monthlyCost: number | null;
      requestsPerMinute: number | null;
    },
  ): Promise<ModelQuota> {
    const quota: ModelQuota = {
      orgId,
      scene,
      ...limits,
      enabled: true,
      updatedAt: new Date(),
    };
    this.quotas.push(quota);
    return quota;
  }

  private sumUsage(
    orgId: Id,
    period: string,
    matches: (row: UsageRow) => boolean,
  ): UsageTotals {
    const totals = { tokensIn: 0, tokensOut: 0, cost: 0 };
    for (const row of this.usage) {
      if (row.orgId !== orgId || row.period !== period || !matches(row)) {
        continue;
      }
      totals.tokensIn += row.delta.tokensIn;
      totals.tokensOut += row.delta.tokensOut;
      totals.cost += row.delta.cost;
    }
    return totals;
  }
}

class ToolDriver implements ModelDriver {
  captured: Array<{
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
  }> = [];
  failModels = new Set<string>();

  async chat(): Promise<{ content: string; tokensIn: number; tokensOut: number }> {
    throw new Error("not used");
  }

  async *chatStream(): AsyncGenerator<{ delta: string; tokensOut: number | null }> {
    throw new Error("not used");
  }

  async chatTools(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
  }): Promise<ToolChatResult> {
    this.captured.push({
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      model: input.model,
      messages: input.messages,
      tools: input.tools,
    });
    if (this.failModels.has(input.model)) {
      throw new Error(`tool call failed for ${input.model}`);
    }
    return {
      content: "",
      toolCalls: [{ id: "call-1", name: "search_knowledge", arguments: { query: "q" } }],
      tokensIn: 100,
      tokensOut: 50,
    };
  }

  async embed(): Promise<number[][]> {
    throw new Error("not used");
  }

  async rerank(): Promise<Array<{ index: number; score: number }>> {
    throw new Error("not used");
  }
}

const orgId = 1;
const now = new Date("2026-12-18T00:00:00Z");

function provider(): ModelProvider {
  return {
    id: 1,
    publicId: "prov-1",
    orgId,
    type: "openai_compatible",
    name: "main",
    package: "aisdk:@ai-sdk/openai-compatible",
    baseUrl: "https://models.test/v1",
    settings: {},
    secretRef: "MODEL_KEY",
    apiKeyCiphertext: "",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
}

let nextProfileId = 10;

function profile(overrides: Partial<ModelProfile> = {}): ModelProfile {
  const id = nextProfileId++;
  return {
    id,
    publicId: `profile-${id}`,
    orgId,
    providerId: 1,
    scene: "qa",
    model: `model-${id}`,
    name: "",
    capabilities: { input: ["text"], output: ["text"] },
    settings: {},
    dimensions: null,
    normalization: "none",
    distanceMetric: "cosine",
    version: 1,
    priceInPer1k: 0,
    priceOutPer1k: 0,
    fallbackProfileId: null,
    isPrimary: false,
    status: "active",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function setup(driver: ModelDriver) {
  const repository = new FakeModelRepository();
  repository.providers.push(provider());
  const usage = new UsageService({
    repository,
    flushIntervalMs: 60_000,
    now: () => now,
  });
  const gateway = new ModelGatewayService({
    repository,
    driver,
    usage,
    secrets: { MODEL_KEY: "top-secret" },
    now: () => now,
  });
  return { repository, usage, gateway };
}

const request = {
  orgId,
  scene: "qa" as const,
  systemPrompt: "system prompt",
  messages: [{ role: "user" as const, content: "hello" }],
  tools: [
    {
      name: "search_knowledge",
      description: "search",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
  ],
};

describe("model gateway tool calling", () => {
  it("passes system prompt, messages and tools to the primary profile", async () => {
    const driver = new ToolDriver();
    const { repository, usage, gateway } = setup(driver);
    const primary = profile({ model: "tools-primary", isPrimary: true, priceInPer1k: 0.001, priceOutPer1k: 0.002 });
    repository.profiles.push(primary);

    const result = await gateway.chatTools(request);
    await usage.flush();

    expect(result.toolCalls).toEqual([
      { id: "call-1", name: "search_knowledge", arguments: { query: "q" } },
    ]);
    expect(driver.captured[0]).toMatchObject({
      baseUrl: "https://models.test/v1",
      apiKey: "top-secret",
      model: "tools-primary",
      messages: [
        { role: "system", content: "system prompt" },
        { role: "user", content: "hello" },
      ],
      tools: request.tools,
    });
    expect(repository.calls).toHaveLength(1);
    expect(repository.calls[0]).toMatchObject({
      model: "tools-primary",
      status: "succeeded",
      fallback: false,
      tokensIn: 100,
      tokensOut: 50,
    });
    expect(repository.calls[0]?.cost).toBeCloseTo(0.0002);
  });

  it("falls back to the fallback profile when the primary tool call fails", async () => {
    const driver = new ToolDriver();
    driver.failModels.add("tools-primary");
    const { repository, usage, gateway } = setup(driver);
    const fallback = profile({ model: "tools-backup" });
    const primary = profile({
      model: "tools-primary",
      isPrimary: true,
      fallbackProfileId: fallback.id,
    });
    repository.profiles.push(primary, fallback);

    const result = await gateway.chatTools(request);
    await usage.flush();

    expect(result.toolCalls).toHaveLength(1);
    expect(driver.captured.map((call) => call.model)).toEqual(["tools-primary", "tools-backup"]);
    expect(repository.calls.map((call) => ({ model: call.model, status: call.status, fallback: call.fallback }))).toEqual([
      { model: "tools-primary", status: "failed", fallback: false },
      { model: "tools-backup", status: "succeeded", fallback: true },
    ]);
  });

  it("rejects with 501 when the driver does not support tools", async () => {
    const driver: ModelDriver = {
      async chat() {
        return { content: "", tokensIn: 0, tokensOut: 0 };
      },
      async *chatStream() {
        yield { delta: "", tokensOut: 0 };
      },
      async embed() {
        return [];
      },
      async rerank() {
        return [];
      },
    };
    const { repository, usage, gateway } = setup(driver);
    repository.profiles.push(profile({ isPrimary: true }));

    await expect(gateway.chatTools(request)).rejects.toMatchObject({
      code: "model_tool_calling_unavailable",
      status: 501,
    });
    await usage.flush();
    expect(repository.calls[0]).toMatchObject({ status: "failed" });
  });

  it("applies the same monthly quota to tool calls", async () => {
    const driver = new ToolDriver();
    const { repository, gateway } = setup(driver);
    const primary = profile({ isPrimary: true });
    repository.profiles.push(primary);
    await repository.setQuota(orgId, "qa", {
      monthlyTokens: 100,
      monthlyCost: null,
      requestsPerMinute: null,
    });
    await repository.addUsage(orgId, primary.id, "2026-12-01", {
      calls: 1,
      tokensIn: 60,
      tokensOut: 50,
      cost: 0,
    });

    await expect(gateway.chatTools(request)).rejects.toMatchObject({
      code: "quota_exceeded",
      status: 429,
    });
    expect(driver.captured).toHaveLength(0);
  });
});
