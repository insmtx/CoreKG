import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { LexiconService } from "../src/application/lexicon-service.js";
import { registerLexiconRoutes } from "../src/interfaces/lexicon.routes.js";

const group = {
  id: 1,
  publicId: "Lx1",
  orgId: 7,
  namespaceId: 3,
  kind: "synonym" as const,
  word: "知识库",
  description: "",
  parentId: null,
  createdAt: new Date("2026-01-02T03:04:05.000Z"),
  updatedAt: new Date("2026-01-02T03:04:05.000Z"),
  children: [
    {
      id: 2,
      publicId: "Lx2",
      orgId: 7,
      namespaceId: 3,
      kind: "synonym" as const,
      word: "文档库",
      description: "",
      parentId: 1,
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
      updatedAt: new Date("2026-01-02T03:04:05.000Z"),
    },
  ],
};

function appWith(captured: { created?: unknown; removed?: unknown } = {}) {
  const app = createServer({
    service: "lexicon-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerLexiconRoutes(app, {
    service: {
      list: async () => [group],
      count: async () => 1,
      get: async (
        _orgId: number,
        _namespaceId: number,
        _kind: string,
        publicId: string,
      ) => {
        if (publicId !== group.publicId) {
          throw new AppError("not_found", 404, "lexicon_entry_not_found");
        }
        return group;
      },
      create: async (input: unknown) => {
        captured.created = input;
        return group;
      },
      update: async () => group,
      remove: async (
        _orgId: number,
        _namespaceId: number,
        _kind: string,
        publicId: string,
      ) => {
        captured.removed = publicId;
      },
    } as unknown as LexiconService,
    authenticator: {
      authenticate: async (request) => {
        if (request.headers.authorization !== "Bearer good") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ kind: "user", userId: 42, orgId: 7 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) =>
        publicIds.map((publicId) => {
          if (publicId !== "ns1") {
            throw new AppError("not_found", 404, "namespace_not_found");
          }
          return 3;
        }),
      publicIds: async () => new Map([[3, "ns1"]]),
    },
    authorizer: {
      require: async () => {},
    },
  });
  return app;
}

describe("lexicon routes", () => {
  it("requires authentication", async () => {
    const app = appWith();
    const response = await app.inject({ method: "GET", url: "/v3/lexicon/synonyms" });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("maps groups to the public shape", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "GET",
      url: "/v3/lexicon/synonyms?word=知&namespace_id=ns1",
      headers: { authorization: "Bearer good" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      total: 1,
      items: [
        {
          id: "Lx1",
          word: "知识库",
          description: "",
          children: [{ id: "Lx2", word: "文档库" }],
          namespace_id: "ns1",
          created_at: "2026-01-02T03:04:05.000Z",
          updated_at: "2026-01-02T03:04:05.000Z",
        },
      ],
    });
    await app.close();
  });

  it("creates inside the caller's namespace and rejects unknown ids", async () => {
    const captured: { created?: unknown } = {};
    const app = appWith(captured);
    const created = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms",
      headers: { authorization: "Bearer good" },
      payload: { word: "RAG", description: "检索增强生成", namespace_id: "ns1" },
    });
    expect(created.statusCode).toBe(200);
    expect(captured.created).toMatchObject({
      orgId: 7,
      namespaceId: 3,
      kind: "major",
      createdBy: 42,
      word: "RAG",
      description: "检索增强生成",
    });

    const missing = await app.inject({
      method: "GET",
      url: "/v3/lexicon/synonyms/nope?namespace_id=ns1",
      headers: { authorization: "Bearer good" },
    });
    expect(missing.statusCode).toBe(404);

    const invalid = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms",
      headers: { authorization: "Bearer good" },
      payload: { word: "", namespace_id: "ns1" },
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });

  it("rejects a missing namespace context", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "GET",
      url: "/v3/lexicon/synonyms",
      headers: { authorization: "Bearer good" },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("deletes by public id", async () => {
    const captured: { removed?: unknown } = {};
    const app = appWith(captured);
    const response = await app.inject({
      method: "DELETE",
      url: `/v3/lexicon/synonyms/${group.publicId}?namespace_id=ns1`,
      headers: { authorization: "Bearer good" },
    });
    expect(response.statusCode).toBe(204);
    expect(captured.removed).toBe(group.publicId);
    await app.close();
  });
});
