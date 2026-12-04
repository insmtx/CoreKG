import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createApplication,
  createDb,
  destroyDb,
  runMigrations,
  type Application,
  type Db,
  type ModuleDefinition,
} from "@corekg/framework";
import { createGatewayModule, type LegacyMappingRepository } from "@corekg/gateway";
import { registerOpenAiRoutes, type ModelGatewayService } from "@corekg/model-gateway";
import type { ChatService } from "@corekg/chat";
import type { DocumentService } from "@corekg/document";
import type { RetrievalService } from "@corekg/retrieval";
import { createMcpModule } from "../src/mcp/module.js";
import { registerLegacyRoutes } from "../src/legacy/routes.js";

const CONFIG = {
  service: "access-e2e",
  host: "127.0.0.1" as const,
  port: 0,
  env: "test" as const,
  logLevel: "silent" as const,
};

const BASE_URLS = {
  COREKG_BASE_URL: "http://corekg.test",
  INSGRAPH_BASE_URL: "http://insgraph.test",
};

class MemoryMappings implements LegacyMappingRepository {
  private readonly rows = new Map<string, number>();
  async findLegacyId(_type: string, legacyId: string): Promise<number | undefined> {
    return this.rows.get(`${_type}:${legacyId}`);
  }
  async findLegacyIdOf(_type: string, _orgId: number, newId: number): Promise<string | undefined> {
    for (const [key, value] of this.rows) {
      if (key.startsWith(`${_type}:`) && value === newId) return key.slice(_type.length + 1);
    }
    return undefined;
  }
  async saveLegacyId(_type: string, legacyId: string, newId: number): Promise<void> {
    this.rows.set(`${_type}:${legacyId}`, newId);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function assertNoAutoIncrementId(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoAutoIncrementId(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (key === "id" && typeof item === "number") {
      throw new Error(`auto-increment id leaked under key "id"`);
    }
    assertNoAutoIncrementId(item);
  }
}

describe("M7 access surface", () => {
  it("lists all 26 MCP tools and proxies a search call", async () => {
    const fetch = async (input: string | URL | Request) => {
      expect(new URL(String(input)).pathname).toBe("/v3/retrieval/query");
      return json({ items: [] });
    };
    const app = createApplication({
      config: CONFIG,
      modules: [
        createMcpModule({
          authenticator: {
            async authenticate() {
              return undefined;
            },
          },
          env: BASE_URLS,
          fetch: fetch as typeof globalThis.fetch,
        }),
      ],
    });
    const headers = {
      authorization: "Bearer test-key",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };

    const listed = await app.app.inject({
      method: "POST",
      url: "/v3/mcp",
      headers,
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    const tools = (listed.json().result as { tools: Array<{ name: string }> }).tools;
    expect(tools).toHaveLength(26);
    expect(tools.map((tool) => tool.name)).toContain("search");

    const called = await app.app.inject({
      method: "POST",
      url: "/v3/mcp",
      headers,
      payload: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "search", arguments: { space_public_ids: ["spc1"], query: "hi" } },
      },
    });
    expect(called.statusCode).toBe(200);
    assertNoAutoIncrementId((called.json() as { result: unknown }).result);
    await app.close();
  });

  it("serves OpenAI-shaped embeddings and rerank", async () => {
    const gateway = {
      async primaryProfile(_orgId: number, scene: string) {
        return scene === "embedding"
          ? { id: 1, model: "embed-v1", dimensions: 3 }
          : { id: 2, model: "rerank-v1", dimensions: null };
      },
      async embed() {
        return { vectors: [[0.1, 0.2, 0.3]] };
      },
      async rerank() {
        return [{ index: 0, score: 0.9 }];
      },
    } as unknown as ModelGatewayService;
    const routes: ModuleDefinition = {
      name: "openai-routes",
      register(server) {
        registerOpenAiRoutes(server, {
          gateway,
          authenticator: {
            async authenticate() {
              return undefined;
            },
            principalOf: () => ({ orgId: 1 }),
          },
        });
      },
    };
    const app = createApplication({ config: CONFIG, modules: [routes] });
    const headers = { authorization: "Bearer token" };

    const embeddings = await app.app.inject({
      method: "POST",
      url: "/v3/embeddings",
      headers,
      payload: { input: ["hello"] },
    });
    expect(embeddings.statusCode).toBe(200);
    expect(embeddings.json()).toEqual({
      object: "list",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2, 0.3] }],
      model: "embed-v1",
      usage: { prompt_tokens: 0, total_tokens: 0 },
    });
    assertNoAutoIncrementId(embeddings.json());

    const rerank = await app.app.inject({
      method: "POST",
      url: "/v3/rerank",
      headers,
      payload: { query: "hello", documents: ["a", "b"], top_n: 5 },
    });
    expect(rerank.statusCode).toBe(200);
    expect(rerank.json()).toEqual({ results: [{ index: 0, relevance_score: 0.9 }] });
    await app.close();
  });

  it("answers legacy endpoints with the envelope and Deprecated, and 501 when disabled", async () => {
    const mappings = new MemoryMappings();
    await mappings.saveLegacyId("forest", "20001", 5);
    const retrieval = {
      async query() {
        return { mode: "fast", degraded: [], tookMs: 1, items: [] };
      },
    } as unknown as RetrievalService;
    const documents = {
      async list() {
        return [];
      },
    } as unknown as DocumentService;
    const chat = {
      async createSession() {
        throw new AppError("internal_error", 500, "unexpected");
      },
    } as unknown as ChatService;

    const routes: ModuleDefinition = {
      name: "legacy-routes",
      register(server) {
        registerLegacyRoutes(server, {
          enabled: new Set(["Search"]),
          sunset: "2027-06-30",
          retrieval,
          documents,
          chat,
          mappings,
          authenticator: {
            async authenticate(request) {
              if (request.headers.authorization !== "Bearer token") {
                throw new AppError("unauthenticated", 401, "unauthenticated");
              }
            },
            principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
          },
          authorizer: { require: async () => undefined },
        });
      },
    };
    const app = createApplication({ config: CONFIG, modules: [routes] });
    const headers = { authorization: "Bearer token" };

    const searched = await app.app.inject({
      method: "POST",
      url: "/v3/keapi.Search",
      headers,
      payload: { request: { forest_ids: [20001], query: "hi" } },
    });
    expect(searched.statusCode).toBe(200);
    expect(searched.headers.deprecated).toBe("true");
    expect(searched.headers.sunset).toBe("2027-06-30");
    expect(searched.json()).toMatchObject({ code: 0, response: { doc_search_result: [] } });

    const disabled = await app.app.inject({
      method: "POST",
      url: "/v3/keapi.ListFile",
      headers,
      payload: { request: { forest_id: 20001 } },
    });
    expect(disabled.statusCode).toBe(501);
    expect(disabled.json()).toMatchObject({ code: 501, message: "legacy_endpoint_disabled" });
    await app.close();
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `access_test_${randomBytes(4).toString("hex")}`;

describe.skipIf(!url)("gateway metering end to end", () => {
  let db: Db;
  let app: Application;
  const orgId = 300;
  const keyId = 900;
  const headers = { authorization: "Bearer metered-key" };

  beforeAll(async () => {
    const admin = createDb(url!);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url!);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(import.meta.dirname, "../../../database/migrations"));
    await sql`insert into organizations (id, public_id, name)
      values (${orgId}, 'org000000300', 'org')`.execute(db);

    const echo: ModuleDefinition = {
      name: "echo",
      register(server) {
        server.get("/v3/echo", async () => ({ ok: true }));
      },
    };
    app = createApplication({
      config: CONFIG,
      db,
      modules: [
        createGatewayModule({
          authenticator: () => ({
            async authenticate() {
              return undefined;
            },
            principalOf: () => ({ orgId, apiKeyId: keyId }),
          }),
          rateLimit: 2,
          windowSeconds: 60,
        }),
        echo,
      ],
    });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await app.close();
      await destroyDb(db);
      const admin = createDb(url!);
      await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
      await destroyDb(admin);
    }
  });

  it("returns 429 with retry-after and logs the key id", async () => {
    const first = await app.app.inject({ method: "GET", url: "/v3/echo", headers });
    const second = await app.app.inject({ method: "GET", url: "/v3/echo", headers });
    const third = await app.app.inject({ method: "GET", url: "/v3/echo", headers });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(third.statusCode).toBe(429);
    expect(third.headers["retry-after"]).toBeDefined();

    let rows: Array<{ count: string; api_key_id: string }> = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      rows = (
        await sql<{ count: string; api_key_id: string }>`
          select count(*)::text as count, max(api_key_id)::text as api_key_id
          from api_call_logs
        `.execute(db)
      ).rows;
      if (rows[0]?.count === "3") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(rows[0]).toEqual({ count: "3", api_key_id: String(keyId) });
  });
});
