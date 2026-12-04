import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { ModelGatewayService } from "../src/application/model-gateway-service.js";
import { registerOpenAiRoutes } from "../src/interfaces/openai.routes.js";

const EMBEDDING_PROFILE = {
  id: 5,
  publicId: "mdl5",
  model: "text-embedding-3-small",
  dimensions: 3,
};

const RERANK_PROFILE = { id: 6, publicId: "mdl6", model: "rerank-1", dimensions: null };

function app(gateway: unknown) {
  const server = createServer({
    service: "openai-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerOpenAiRoutes(server, {
    gateway: gateway as ModelGatewayService,
    authenticator: {
      async authenticate(request) {
        if (request.headers.authorization !== "Bearer token") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ orgId: 1 }),
    },
  });
  return server;
}

function gateway(overrides: Record<string, unknown> = {}) {
  return {
    async primaryProfile(_orgId: number, scene: string) {
      return scene === "embedding" ? EMBEDDING_PROFILE : RERANK_PROFILE;
    },
    async embed(input: { texts: string[] }) {
      return {
        vectors: input.texts.map((_, index) => (index === 1 ? null : [0.1, 0.2, 0.3])),
        failedIndices: input.texts.length > 1 ? [1] : [],
      };
    },
    async rerank() {
      return [
        { index: 0, score: 0.9 },
        { index: 2, score: 0.4 },
      ];
    },
    ...overrides,
  };
}

describe("POST /v3/embeddings", () => {
  it("wraps a string input and omits failed rows", async () => {
    const server = app(gateway());
    const response = await server.inject({
      method: "POST",
      url: "/v3/embeddings",
      headers: { authorization: "Bearer token" },
      payload: { input: ["a", "b", "c"] },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.object).toBe("list");
    expect(body.model).toBe("text-embedding-3-small");
    expect(body.data).toEqual([
      { object: "embedding", index: 0, embedding: [0.1, 0.2, 0.3] },
      { object: "embedding", index: 2, embedding: [0.1, 0.2, 0.3] },
    ]);
  });

  it("accepts a single string input", async () => {
    const server = app(gateway());
    const response = await server.inject({
      method: "POST",
      url: "/v3/embeddings",
      headers: { authorization: "Bearer token" },
      payload: { input: "a" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toHaveLength(1);
  });

  it("rejects a dimensions mismatch", async () => {
    const server = app(gateway());
    const response = await server.inject({
      method: "POST",
      url: "/v3/embeddings",
      headers: { authorization: "Bearer token" },
      payload: { input: "a", dimensions: 9 },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("embedding_dimension_mismatch");
  });

  it("answers 400 without an embedding profile", async () => {
    const server = app(gateway({ async primaryProfile() { return undefined; } }));
    const response = await server.inject({
      method: "POST",
      url: "/v3/embeddings",
      headers: { authorization: "Bearer token" },
      payload: { input: "a" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("model_profile_not_found");
  });

  it("requires a credential", async () => {
    const server = app(gateway());
    const response = await server.inject({
      method: "POST",
      url: "/v3/embeddings",
      payload: { input: "a" },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe("POST /v3/rerank", () => {
  it("maps ranked documents to relevance scores", async () => {
    const server = app(gateway());
    const response = await server.inject({
      method: "POST",
      url: "/v3/rerank",
      headers: { authorization: "Bearer token" },
      payload: { query: "q", documents: ["a", "b", "c"], top_n: 2 },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().results).toEqual([
      { index: 0, relevance_score: 0.9 },
      { index: 2, relevance_score: 0.4 },
    ]);
  });

  it("rejects an empty document list", async () => {
    const server = app(gateway());
    const response = await server.inject({
      method: "POST",
      url: "/v3/rerank",
      headers: { authorization: "Bearer token" },
      payload: { query: "q", documents: [] },
    });
    expect(response.statusCode).toBe(400);
  });
});
