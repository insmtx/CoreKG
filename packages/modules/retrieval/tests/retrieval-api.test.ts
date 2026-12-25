import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { RetrievalOutput } from "../src/domain/retrieval.js";
import type { RetrievalService } from "../src/application/retrieval-service.js";
import { registerRetrievalRoutes } from "../src/interfaces/retrieval.routes.js";

const TOKEN = "test-internal-token";

const output = (): RetrievalOutput => ({
  mode: "semantic",
  degraded: [],
  tookMs: 12,
  items: [
    {
      kind: "passage",
      passageId: 7,
      passagePublicId: "Pp7",
      documentId: 8,
      documentPublicId: "Dd8",
      documentVersionId: 9,
      documentVersionPublicId: "Vv9",
      namespaceId: 10,
      content: "policy",
      contentType: "text",
      headingPath: ["Policy", "Coverage"],
      pageStart: 1,
      pageEnd: 1,
      scores: { recall: 0.03, rerank: 0.9, final: 0.9 },
      evidence: [{ publicId: "Ee1", type: "document_passage", page: 1, blockId: "b1" }],
    },
  ],
});

function appWith(overrides: { output?: RetrievalOutput; captured?: unknown[] } = {}) {
  const app = createServer({
    service: "retrieval-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerRetrievalRoutes(app, {
    service: {
      query: async (input: unknown) => {
        overrides.captured?.push(input);
        return overrides.output ?? output();
      },
    } as unknown as RetrievalService,
    authenticator: {
      async authenticate(request) {
        if (request.headers.authorization !== "Bearer good") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ kind: "user", userId: 2, orgId: 1 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) => {
        if (publicIds.includes("missing")) {
          throw new AppError("not_found", 404, "namespace_not_found");
        }
        return publicIds.map(() => 10);
      },
      publicIds: async () => new Map([[10, "Ns10"]]),
    },
    token: TOKEN,
  });
  return app;
}

describe("retrieval routes", () => {
  it("rejects internal calls without the token", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/retrieval/query",
      payload: { org_id: 1, namespace_ids: [10], subject_type: "user", subject_id: 2, query: "x" },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("returns internal ids for internal callers", async () => {
    const captured: unknown[] = [];
    const app = appWith({ captured });
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/retrieval/query",
      headers: { "x-internal-token": TOKEN },
      payload: {
        org_id: 1,
        namespace_ids: [10],
        subject_type: "user",
        subject_id: 2,
        query: "x",
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { items: Array<Record<string, unknown>> };
    expect(body.items[0]!["passage_id"]).toBe(7);
    expect(body.items[0]!["namespace_id"]).toBe(10);
    expect(captured[0]).toMatchObject({
      orgId: 1,
      namespaceIds: [10],
      query: "x",
      aclSubject: { type: "user", id: 2 },
    });
    await app.close();
  });

  it("validates internal bodies", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/retrieval/query",
      headers: { "x-internal-token": TOKEN },
      payload: { org_id: "1" },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("requires a bearer token on the public route", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/retrieval/query",
      payload: { namespace_ids: ["S1"], query: "x" },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("maps public ids out and keeps the trace id", async () => {
    const captured: unknown[] = [];
    const app = appWith({ captured });
    const response = await app.inject({
      method: "POST",
      url: "/v3/retrieval/query",
      headers: { authorization: "Bearer good" },
      payload: { namespace_ids: ["S1"], query: "x", top_k: 5 },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      trace_id: string;
      items: Array<Record<string, unknown>>;
    };
    expect(body.trace_id).toBe(response.headers["x-trace-id"]);
    expect(body.items[0]).toMatchObject({
      passage_public_id: "Pp7",
      document_public_id: "Dd8",
      document_version_public_id: "Vv9",
      namespace_id: "Ns10",
      heading_path: ["Policy", "Coverage"],
    });
    expect(body.items[0]).not.toHaveProperty("passage_id");
    expect(captured[0]).toMatchObject({ namespaceIds: [10], topK: 5 });
    await app.close();
  });

  it("accepts public namespace_ids and internal namespace_ids payloads", async () => {
    const captured: unknown[] = [];
    const app = appWith({ captured });
    const publicResponse = await app.inject({
      method: "POST",
      url: "/v3/retrieval/query",
      headers: { authorization: "Bearer good" },
      payload: { namespace_ids: ["S1"], query: "x" },
    });
    expect(publicResponse.statusCode).toBe(200);
    expect(captured[0]).toMatchObject({ namespaceIds: [10] });
    const internalResponse = await app.inject({
      method: "POST",
      url: "/internal/v3/retrieval/query",
      headers: { "x-internal-token": TOKEN },
      payload: {
        org_id: 1,
        namespace_ids: [10],
        subject_type: "user",
        subject_id: 2,
        query: "x",
      },
    });
    expect(internalResponse.statusCode).toBe(200);
    expect(captured[1]).toMatchObject({ namespaceIds: [10] });
    await app.close();
  });

  it("returns 404 for a namespace public id outside the org", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/retrieval/query",
      headers: { authorization: "Bearer good" },
      payload: { namespace_ids: ["missing"], query: "x" },
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("validates public bodies", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/retrieval/query",
      headers: { authorization: "Bearer good" },
      payload: { namespace_ids: [], query: " " },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });
});
