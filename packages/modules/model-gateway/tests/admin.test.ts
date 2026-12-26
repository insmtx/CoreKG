import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, createId, createServer, destroyDb, runMigrations, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  createModelGatewayServices,
  periodStart,
  type ChatResult,
  type ModelAuthenticator,
  type ModelDriver,
  type ModelPrincipal,
  type RankedDocument,
} from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `gateway_admin_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const encryptionKey = randomBytes(32).toString("base64");

class FakeDriver implements ModelDriver {
  lastApiKey = "";
  lastSettings: Record<string, unknown> | undefined;
  async chat(input: {
    apiKey: string;
    model: string;
    settings?: Record<string, unknown>;
  }): Promise<Omit<ChatResult, "profileId">> {
    this.lastApiKey = input.apiKey;
    this.lastSettings = input.settings;
    return { content: "pong", tokensIn: 1, tokensOut: 1 };
  }
  async *chatStream() {
    yield { delta: "pong", tokensOut: 1 };
  }
  async embed(input: { texts: string[] }): Promise<number[][]> {
    return input.texts.map(() => [0.1, 0.2]);
  }
  async rerank(): Promise<RankedDocument[]> {
    return [];
  }
}

function authenticator(principal: ModelPrincipal): ModelAuthenticator {
  return {
    async authenticate() {},
    principalOf: () => principal,
  };
}

describe.skipIf(!url)("model admin API", () => {
  let db: Db;
  let orgId: Id;
  let app!: ReturnType<typeof createServer>;
  let driver: FakeDriver;
  let admin: ModelPrincipal;
  let member: ModelPrincipal;

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    admin = { orgId, sysRole: "sys_admin" };
    member = { orgId, sysRole: "sys_member" };
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  beforeEach(async () => {
    await app?.close();
    await sql`truncate model_profiles, model_providers, model_calls, model_usage, model_quotas cascade`.execute(db);
    driver = new FakeDriver();
    const services = createModelGatewayServices(db, {
      driver,
      env: {
        MODEL_KEY: "secret",
        MODEL_ENCRYPTION_KEY: encryptionKey,
        MODEL_PROVIDER_HOST_ALLOWLIST: "models.test,fake-model",
      },
    });
    app = createServer({
      service: "model-admin-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    const { registerModelRoutes } = await import("../src/interfaces/model.routes.js");
    registerModelRoutes(app, { admin: services.admin, authenticator: authenticator(admin) });
  });

  async function createProvider(): Promise<string> {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "main", base_url: "https://models.test", secret_ref: "MODEL_KEY" },
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as { id: string }).id;
  }

  async function createProfile(providerId: string, body: Record<string, unknown> = {}): Promise<string> {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/profiles",
      payload: {
        provider_id: providerId,
        scene: "qa",
        model: "gpt-test",
        is_primary: true,
        ...body,
      },
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as { id: string }).id;
  }

  it("creates, lists, patches and deletes providers and profiles", async () => {
    const providerId = await createProvider();
    const list = await app.inject({ method: "GET", url: "/v3/models/providers" });
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);

    const profileId = await createProfile(providerId);
    const profiles = await app.inject({ method: "GET", url: "/v3/models/profiles" });
    expect((profiles.json() as { items: Array<{ provider_id: string }> }).items[0]!.provider_id).toBe(
      providerId,
    );

    const patched = await app.inject({
      method: "PATCH",
      url: `/v3/models/profiles/${profileId}`,
      payload: { model: "gpt-next" },
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { model: string }).model).toBe("gpt-next");

    const probe = await app.inject({
      method: "POST",
      url: `/v3/models/profiles/${profileId}/test`,
    });
    expect(probe.statusCode).toBe(200);
    expect((probe.json() as { ok: boolean }).ok).toBe(true);

    expect((await app.inject({ method: "DELETE", url: `/v3/models/profiles/${profileId}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: `/v3/models/providers/${providerId}` })).statusCode).toBe(204);
  });

  it("rejects an embedding profile without dimensions", async () => {
    const providerId = await createProvider();
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/profiles",
      payload: { provider_id: providerId, scene: "embedding", model: "embed-test" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("rejects a secret_ref outside the MODEL_ namespace", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "main", base_url: "https://models.test", secret_ref: "DATABASE_URL" },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { code: string }).code).toBe("invalid_argument");
  });

  it("rejects a non-http provider URL", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "main", base_url: "file:///etc/passwd" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("rejects a cloud metadata endpoint as provider URL", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "main", base_url: "http://169.254.169.254/latest/meta-data" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("enforces the provider host allowlist", async () => {
    const denied = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "evil", base_url: "http://evil.test/v1" },
    });
    expect(denied.statusCode).toBe(400);
    expect((denied.json() as { message: string }).message).toBe("provider_host_not_allowed");

    const allowed = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "fake", base_url: "http://fake-model:8080/v1" },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it("returns 409 for a second active primary profile in one scene", async () => {
    const providerId = await createProvider();
    await createProfile(providerId);
    const second = await app.inject({
      method: "POST",
      url: "/v3/models/profiles",
      payload: { provider_id: providerId, scene: "qa", model: "other", is_primary: true },
    });
    expect(second.statusCode).toBe(409);
  });

  it("upserts quotas and lists them", async () => {
    const put = await app.inject({
      method: "PUT",
      url: "/v3/models/quotas",
      payload: { scene: "qa", monthly_tokens: 1000, monthly_cost: 2.5, requests_per_minute: 30 },
    });
    expect(put.statusCode).toBe(200);

    const list = await app.inject({ method: "GET", url: "/v3/models/quotas" });
    expect((list.json() as { items: unknown[] }).items).toEqual([
      expect.objectContaining({
        scene: "qa",
        monthly_tokens: 1000,
        monthly_cost: 2.5,
        requests_per_minute: 30,
      }),
    ]);
  });

  it("lists usage rows by public profile id", async () => {
    const providerId = await createProvider();
    const profileId = await createProfile(providerId);
    await sql`
      insert into model_usage (org_id, profile_id, period_start, calls, tokens_in, tokens_out, cost)
      select ${orgId}, id, ${periodStart(new Date())}, 1, 10, 5, 0.1
      from model_profiles where public_id = ${profileId}
    `.execute(db);

    const response = await app.inject({ method: "GET", url: "/v3/models/usage" });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { items: unknown[] }).items).toEqual([
      expect.objectContaining({ profile_id: profileId, calls: 1, tokens_in: 10, tokens_out: 5 }),
    ]);
  });

  it("encrypts a stored provider key and never echoes it", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "own", base_url: "https://models.test", api_key: "plain-secret" },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { has_api_key: boolean }).has_api_key).toBe(true);
    expect(JSON.stringify(response.json())).not.toContain("plain-secret");

    const stored = await sql<{ api_key_ciphertext: string }>`
      select api_key_ciphertext from model_providers where name = 'own'
    `.execute(db);
    expect(stored.rows[0]!.api_key_ciphertext).toMatch(/^v1\./);
    expect(stored.rows[0]!.api_key_ciphertext).not.toContain("plain-secret");
  });

  it("records provider package, settings and encrypted key from config-style settings", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: {
        name: "compatible",
        package: "aisdk:@ai-sdk/openai-compatible",
        settings: {
          baseURL: "https://models.test/v1",
          apiKey: "settings-secret",
          timeoutMs: 5000,
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const created = response.json() as {
      id: string;
      package: string;
      base_url: string;
      settings: Record<string, unknown>;
      has_api_key: boolean;
    };
    expect(created).toMatchObject({
      package: "aisdk:@ai-sdk/openai-compatible",
      base_url: "https://models.test/v1",
      settings: { timeoutMs: 5000 },
      has_api_key: true,
    });
    expect(JSON.stringify(created)).not.toContain("settings-secret");

    const stored = await sql<{ api_key_ciphertext: string; settings: Record<string, unknown> }>`
      select api_key_ciphertext, settings from model_providers where public_id = ${created.id}
    `.execute(db);
    expect(stored.rows[0]!.api_key_ciphertext).toMatch(/^v1\./);
    expect(JSON.stringify(stored.rows[0]!.settings)).not.toContain("settings-secret");
    expect(JSON.stringify(stored.rows[0]!.settings)).not.toContain("models.test");

    const profileId = await createProfile(created.id);
    const probe = await app.inject({
      method: "POST",
      url: `/v3/models/profiles/${profileId}/test`,
    });
    expect((probe.json() as { ok: boolean }).ok).toBe(true);
    expect(driver.lastApiKey).toBe("settings-secret");
  });

  it("records and forwards profile name, capabilities and settings", async () => {
    const providerId = await createProvider();
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/profiles",
      payload: {
        provider_id: providerId,
        scene: "qa",
        model: "qwen3.8-flash",
        name: "qwen3.8-flash",
        capabilities: { input: ["text", "image"], output: ["text"] },
        settings: { topP: 0.95, frequencyPenalty: 0.1, presencePenalty: 0 },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      model: "qwen3.8-flash",
      name: "qwen3.8-flash",
      capabilities: { input: ["text", "image"], output: ["text"] },
      settings: { topP: 0.95, frequencyPenalty: 0.1, presencePenalty: 0 },
    });
    const profileId = (response.json() as { id: string }).id;

    const list = await app.inject({ method: "GET", url: "/v3/models/profiles" });
    expect((list.json() as { items: unknown[] }).items).toEqual([
      expect.objectContaining({
        id: profileId,
        name: "qwen3.8-flash",
        capabilities: { input: ["text", "image"], output: ["text"] },
        settings: { topP: 0.95, frequencyPenalty: 0.1, presencePenalty: 0 },
      }),
    ]);

    const probe = await app.inject({
      method: "POST",
      url: `/v3/models/profiles/${profileId}/test`,
    });
    expect((probe.json() as { ok: boolean }).ok).toBe(true);
    expect(driver.lastSettings).toEqual({
      topP: 0.95,
      frequencyPenalty: 0.1,
      presencePenalty: 0,
    });
  });

  it("uses the decrypted provider key for calls", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "own", base_url: "https://models.test", api_key: "plain-secret" },
    });
    const providerId = (created.json() as { id: string }).id;
    const profileId = await createProfile(providerId);

    const probe = await app.inject({
      method: "POST",
      url: `/v3/models/profiles/${profileId}/test`,
    });
    expect((probe.json() as { ok: boolean }).ok).toBe(true);
    expect(driver.lastApiKey).toBe("plain-secret");
  });

  it("tests an unsaved provider draft", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers/test",
      payload: { base_url: "https://models.test", api_key: "draft-key", model: "gpt-test" },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { ok: boolean }).ok).toBe(true);
    expect(driver.lastApiKey).toBe("draft-key");
  });

  it("rejects a provider key when no master key is configured", async () => {
    await app.close();
    const services = createModelGatewayServices(db, {
      driver: new FakeDriver(),
      env: { MODEL_KEY: "secret" },
    });
    app = createServer({
      service: "model-admin-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    const { registerModelRoutes } = await import("../src/interfaces/model.routes.js");
    registerModelRoutes(app, { admin: services.admin, authenticator: authenticator(admin) });

    const response = await app.inject({
      method: "POST",
      url: "/v3/models/providers",
      payload: { name: "own", base_url: "https://models.test", api_key: "plain-secret" },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { message: string }).message).toBe(
      "model_encryption_key_not_configured",
    );
  });

  it("denies non-admin callers", async () => {
    await app.close();
    const services = createModelGatewayServices(db, {
      driver: new FakeDriver(),
      env: { MODEL_KEY: "secret" },
    });
    app = createServer({
      service: "model-admin-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    const { registerModelRoutes } = await import("../src/interfaces/model.routes.js");
    registerModelRoutes(app, { admin: services.admin, authenticator: authenticator(member) });

    const response = await app.inject({ method: "GET", url: "/v3/models/providers" });
    expect(response.statusCode).toBe(403);
  });
});
