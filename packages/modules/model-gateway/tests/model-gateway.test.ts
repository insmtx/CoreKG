import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, createId, destroyDb, runMigrations, runWithRequestContext, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  ModelGatewayService,
  PostgresModelRepository,
  UsageService,
  periodStart,
  type ChatMessage,
  type ChatResult,
  type ModelDriver,
  type RankedDocument,
} from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `gateway_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

class FakeDriver implements ModelDriver {
  chatCalls: Array<{ model: string; messages: ChatMessage[] }> = [];
  embedCalls: string[][] = [];
  rerankCalls = 0;
  failModels = new Set<string>();
  failAfterFirst = new Set<string>();
  failTexts = new Set<string>();
  dimensions = 2;
  tokensIn = 1_000;
  tokensOut = 500;

  async chat(input: {
    model: string;
    messages: ChatMessage[];
  }): Promise<Omit<ChatResult, "profileId">> {
    this.chatCalls.push({ model: input.model, messages: input.messages });
    if (this.failModels.has(input.model)) {
      throw new Error(`upstream failed for ${input.model}`);
    }
    return { content: `answer from ${input.model}`, tokensIn: this.tokensIn, tokensOut: this.tokensOut };
  }

  async *chatStream(input: { model: string; messages: ChatMessage[] }) {
    this.chatCalls.push({ model: input.model, messages: input.messages });
    if (this.failModels.has(input.model)) {
      throw new Error(`stream failed for ${input.model}`);
    }
    yield { delta: `answer from ${input.model}`, tokensOut: null };
    if (this.failAfterFirst.has(input.model)) {
      throw new Error(`stream broke for ${input.model}`);
    }
    yield { delta: "!", tokensOut: this.tokensOut };
  }

  async embed(input: { texts: string[] }): Promise<number[][]> {    this.embedCalls.push(input.texts);
    if (input.texts.some((text) => this.failTexts.has(text))) {
      throw new Error("embedding batch failed");
    }
    return input.texts.map(() => Array.from({ length: this.dimensions }, () => 0.1));
  }

  async rerank(): Promise<RankedDocument[]> {
    this.rerankCalls += 1;
    return [{ index: 1, score: 0.9 }];
  }
}

describe.skipIf(!url)("model gateway", () => {
  let db: Db;
  let orgId: Id;
  let repository: PostgresModelRepository;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    repository = new PostgresModelRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  beforeEach(async () => {
    await sql`truncate model_profiles, model_providers, model_calls, model_usage, model_quotas cascade`.execute(db);
  });

  async function provider(secretRef = "MODEL_KEY"): Promise<Id> {
    const result = await sql<{ id: string }>`
      insert into model_providers (public_id, org_id, type, name, base_url, secret_ref)
      values (${createId()}, ${orgId}, 'openai_compatible', 'main', 'https://models.test', ${secretRef})
      returning id
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  async function profile(input: {
    providerId: Id;
    scene?: string;
    model?: string;
    dimensions?: number | null;
    isPrimary?: boolean;
    fallbackProfileId?: Id | null;
    priceIn?: number;
    priceOut?: number;
  }): Promise<Id> {
    const result = await sql<{ id: string }>`
      insert into model_profiles (
        public_id, org_id, provider_id, scene, model, dimensions, is_primary,
        fallback_profile_id, price_in_per_1k, price_out_per_1k
      ) values (
        ${createId()}, ${orgId}, ${input.providerId}, ${input.scene ?? "qa"},
        ${input.model ?? "gpt-test"},
        ${input.scene === "embedding" ? (input.dimensions ?? 2) : null},
        ${input.isPrimary ?? false}, ${input.fallbackProfileId ?? null},
        ${input.priceIn ?? 0}, ${input.priceOut ?? 0}
      ) returning id
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  function services(driver: ModelDriver, env: NodeJS.ProcessEnv = { MODEL_KEY: "top-secret" }) {
    const usage = new UsageService({ repository, flushIntervalMs: 60_000 });
    const gateway = new ModelGatewayService({ repository, driver, usage, secrets: env });
    return { usage, gateway };
  }

  async function calls(): Promise<
    Array<{ model: string; status: string; fallback: boolean; tokens_in: number; cost: string; trace_id: string }>
  > {
    const result = await sql<{
      model: string;
      status: string;
      fallback: boolean;
      tokens_in: number;
      cost: string;
      trace_id: string;
    }>`select model, status, fallback, tokens_in, cost, trace_id from model_calls order by id asc`.execute(db);
    return result.rows;
  }

  it("routes chat to the primary profile and records usage and cost", async () => {
    const providerId = await provider();
    const profileId = await profile({
      providerId,
      isPrimary: true,
      model: "gpt-primary",
      priceIn: 0.001,
      priceOut: 0.002,
    });
    const driver = new FakeDriver();
    const { usage, gateway } = services(driver);

    const result = await runWithRequestContext({ traceId: "trace-model-1" }, () =>
      gateway.chat({
        orgId,
        scene: "qa",
        messages: [{ role: "user", content: "hello" }],
      }),
    );
    await usage.flush();

    expect(result.content).toBe("answer from gpt-primary");
    expect(result.profileId).toBe(profileId);
    expect(driver.chatCalls[0]!.model).toBe("gpt-primary");
    const usageRow = await repository.usageFor(orgId, profileId, periodStart(new Date()));
    expect(usageRow).toEqual({ tokensIn: 1_000, tokensOut: 500, cost: 0.002 });
    const callsUsed = await sql<{ calls: string }>`
      select calls from model_usage where org_id = ${orgId} and profile_id = ${profileId}
    `.execute(db);
    expect(callsUsed.rows[0]!.calls).toBe("1");
    const rows = await calls();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      model: "gpt-primary",
      status: "succeeded",
      fallback: false,
      tokens_in: 1000,
      cost: "0.002000",
      trace_id: "trace-model-1",
    });
  });

  it("streams chat chunks and records usage once", async () => {
    const providerId = await provider();
    const profileId = await profile({
      providerId,
      isPrimary: true,
      model: "gpt-stream",
      priceOut: 0.002,
    });
    const driver = new FakeDriver();
    const { usage, gateway } = services(driver);

    const chunks: string[] = [];
    await runWithRequestContext({ traceId: "trace-stream-1" }, async () => {
      for await (const chunk of gateway.chatStream({
        orgId,
        scene: "qa",
        messages: [{ role: "user", content: "hello" }],
      })) {
        chunks.push(chunk.delta);
      }
    });
    await usage.flush();

    expect(chunks.join("")).toBe("answer from gpt-stream!");
    const callsUsed = await sql<{ calls: string }>`
      select calls from model_usage where org_id = ${orgId} and profile_id = ${profileId}
    `.execute(db);
    expect(callsUsed.rows[0]!.calls).toBe("1");
    const rows = await calls();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      model: "gpt-stream",
      status: "succeeded",
      fallback: false,
      tokens_in: 0,
      trace_id: "trace-stream-1",
    });
  });

  it("falls back only before the first streamed token", async () => {
    const providerId = await provider();
    const fallbackId = await profile({ providerId, model: "gpt-backup" });
    await profile({
      providerId,
      isPrimary: true,
      model: "gpt-primary",
      fallbackProfileId: fallbackId,
    });
    const driver = new FakeDriver();
    driver.failModels.add("gpt-primary");
    const { gateway } = services(driver);

    const chunks: string[] = [];
    for await (const chunk of gateway.chatStream({
      orgId,
      scene: "qa",
      messages: [{ role: "user", content: "hello" }],
    })) {
      chunks.push(chunk.delta);
    }
    expect(chunks.join("")).toBe("answer from gpt-backup!");

    driver.failModels.clear();
    driver.failAfterFirst.add("gpt-primary");
    await expect(async () => {
      for await (const chunk of gateway.chatStream({
        orgId,
        scene: "qa",
        messages: [{ role: "user", content: "hello" }],
      })) {
        // consume until the upstream breaks
        expect(chunk.delta).toBeTypeOf("string");
      }
    }).rejects.toThrow("stream broke for gpt-primary");
  });

  it("switches to the fallback profile when the primary fails", async () => {
    const providerId = await provider();
    const fallbackId = await profile({ providerId, model: "gpt-backup" });
    await profile({
      providerId,
      model: "gpt-primary",
      isPrimary: true,
      fallbackProfileId: fallbackId,
    });
    const driver = new FakeDriver();
    driver.failModels.add("gpt-primary");
    const { usage, gateway } = services(driver);

    const result = await gateway.chat({
      orgId,
      scene: "qa",
      messages: [{ role: "user", content: "hello" }],
    });
    await usage.flush();

    expect(result.content).toBe("answer from gpt-backup");
    // Audit must reflect the profile that actually answered, not the primary.
    expect(result.profileId).toBe(fallbackId);
    expect(driver.chatCalls.map((call) => call.model)).toEqual(["gpt-primary", "gpt-backup"]);
    const rows = await calls();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ model: "gpt-primary", status: "failed", fallback: false });
    expect(rows[1]).toMatchObject({ model: "gpt-backup", status: "succeeded", fallback: true });
  });

  it("reports a missing secret without leaking it", async () => {
    const providerId = await provider("MODEL_MISSING_KEY");
    await profile({ providerId, isPrimary: true });
    const driver = new FakeDriver();
    const { usage, gateway } = services(driver, {});

    const failure = await gateway
      .chat({ orgId, scene: "qa", messages: [{ role: "user", content: "x" }] })
      .catch((error: unknown) => error);
    await usage.flush();

    expect(failure).toMatchObject({ code: "model_secret_missing", status: 400 });
    expect(String(failure)).not.toContain("top-secret");
    expect(driver.chatCalls).toHaveLength(0);
    expect(await calls()).toHaveLength(1);
  });

  it("refuses to read an env secret outside the MODEL_ namespace", async () => {
    const providerId = await provider("DATABASE_URL");
    await profile({ providerId, isPrimary: true });
    const driver = new FakeDriver();
    const { gateway } = services(driver, { DATABASE_URL: "postgres://user:pass@db/corekg" });

    const failure = await gateway
      .chat({ orgId, scene: "qa", messages: [{ role: "user", content: "x" }] })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "model_secret_ref_invalid", status: 400 });
    expect(String(failure)).not.toContain("postgres://");
    expect(driver.chatCalls).toHaveLength(0);
  });

  it("rejects an embedding whose length differs from the profile", async () => {
    const providerId = await provider();
    const profileId = await profile({ providerId, scene: "embedding", dimensions: 4 });
    const driver = new FakeDriver();
    driver.dimensions = 2;
    const { usage, gateway } = services(driver);

    const failure = await gateway
      .embed({ orgId, profileId, texts: ["a"] })
      .catch((error: unknown) => error);
    await usage.flush();

    expect(failure).toMatchObject({ code: "embedding_dimension_mismatch", status: 400 });
    expect(await repository.usageFor(orgId, profileId, periodStart(new Date()))).toEqual({
      tokensIn: 0,
      tokensOut: 0,
      cost: 0,
    });
  });

  it("splits embedding batches and retries failed rows one by one", async () => {
    const providerId = await provider();
    const profileId = await profile({ providerId, scene: "embedding", dimensions: 2 });
    const driver = new FakeDriver();
    driver.failTexts.add("bad");
    const { usage, gateway } = services(driver);
    const texts = Array.from({ length: 70 }, (_, index) => `text-${index}`);
    texts[64] = "bad";

    const result = await gateway.embed({ orgId, profileId, texts });
    await usage.flush();

    expect(result.failedIndices).toEqual([64]);
    expect(result.vectors).toHaveLength(70);
    expect(result.vectors[64]).toBeNull();
    expect(result.vectors[0]).toHaveLength(2);
    expect(driver.embedCalls[0]).toHaveLength(64);
    expect(driver.embedCalls[1]).toHaveLength(6);
    expect(Math.max(...driver.embedCalls.map((batch) => batch.length))).toBe(64);
  });

  it("returns empty vectors for an empty embedding request", async () => {
    const providerId = await provider();
    const profileId = await profile({ providerId, scene: "embedding", dimensions: 2 });
    const driver = new FakeDriver();
    const { usage, gateway } = services(driver);

    const result = await gateway.embed({ orgId, profileId, texts: [] });
    await usage.flush();

    expect(result).toEqual({ vectors: [], failedIndices: [] });
    expect(driver.embedCalls).toHaveLength(0);
    expect(await calls()).toHaveLength(0);
  });

  it("rejects a call once the monthly token quota is spent", async () => {
    const providerId = await provider();
    const profileId = await profile({ providerId, isPrimary: true });
    await repository.addUsage(orgId, profileId, periodStart(new Date()), {
      calls: 1,
      tokensIn: 60,
      tokensOut: 50,
      cost: 0,
    });
    await repository.setQuota(orgId, "qa", {
      monthlyTokens: 100,
      monthlyCost: null,
      requestsPerMinute: null,
    });
    const driver = new FakeDriver();
    const { gateway } = services(driver);

    const failure = await gateway
      .chat({ orgId, scene: "qa", messages: [{ role: "user", content: "x" }] })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "quota_exceeded", status: 429 });
    expect((failure as { details?: { retry_after?: number } }).details?.retry_after).toBeGreaterThan(0);
    expect(driver.chatCalls).toHaveLength(0);
  });

  it("rate limits requests per minute for an org and scene", async () => {
    const providerId = await provider();
    await profile({ providerId, isPrimary: true });
    await repository.setQuota(orgId, "qa", {
      monthlyTokens: null,
      monthlyCost: null,
      requestsPerMinute: 2,
    });
    const driver = new FakeDriver();
    const { gateway } = services(driver);
    const request = { orgId, scene: "qa" as const, messages: [{ role: "user" as const, content: "x" }] };

    await gateway.chat(request);
    await gateway.chat(request);
    const failure = await gateway.chat(request).catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "rate_limited", status: 429 });
    expect(driver.chatCalls).toHaveLength(2);
  });

  it("runs rerank through the named profile", async () => {
    const providerId = await provider();
    const profileId = await profile({ providerId, scene: "rerank" });
    const driver = new FakeDriver();
    const { usage, gateway } = services(driver);

    const results = await gateway.rerank({
      orgId,
      profileId,
      query: "q",
      documents: ["a", "b"],
      topN: 2,
    });
    await usage.flush();

    expect(results).toEqual([{ index: 1, score: 0.9 }]);
    expect(driver.rerankCalls).toBe(1);
    expect(await calls()).toHaveLength(1);
  });
});
