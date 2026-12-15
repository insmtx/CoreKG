import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { ContextService } from "../src/application/context-service.js";
import { registerContextRoutes } from "../src/interfaces/context.routes.js";

function appWith(captured: unknown[] = []) {
  const app = createServer({
    service: "context-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerContextRoutes(app, {
    service: {
      async resolve(input: unknown) {
        captured.push(input);
        return {
          items: [
            {
              type: "passage" as const,
              passagePublicId: "Pp1",
              namespaceId: 10,
              documentPublicId: "Dd1",
              documentVersionPublicId: "Vv1",
              content: "policy",
              score: 0.7,
              evidence: [
                { publicId: "Ee1", type: "document_passage", page: 2, blockId: "b1" },
              ],
            },
          ],
          totalTokens: 12,
          droppedItems: 0,
          degraded: ["rerank_unavailable"],
        };
      },
    } as unknown as ContextService,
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
      publicIds: async () => new Map([[10, "Ss1"]]),
    },
  });
  return app;
}

const body = {
  space_public_ids: ["Ss1"],
  task: { type: "qa", subjects: [] },
  max_tokens: 100,
};

describe("context routes", () => {
  it("requires a bearer token", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/context/resolve",
      payload: body,
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("maps internal ids back to public ids and keeps the trace id", async () => {
    const captured: unknown[] = [];
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/context/resolve",
      headers: { authorization: "Bearer good" },
      payload: body,
    });
    expect(response.statusCode).toBe(200);
    const json = response.json() as {
      trace_id: string;
      items: Array<Record<string, unknown>>;
    };
    expect(json.trace_id).toBe(response.headers["x-trace-id"]);
    expect(json.items[0]).toMatchObject({
      type: "passage",
      ref_public_id: "Pp1",
      namespace_id: "Ss1",
      space_public_id: "Ss1",
      document_version_public_id: "Vv1",
    });
    expect(json.items[0]).not.toHaveProperty("spaceId");
    expect(captured[0]).toMatchObject({
      orgId: 1,
      namespaceIds: [10],
      subject: { type: "user", id: 2 },
      maxTokens: 100,
    });
    await app.close();
  });

  it("accepts namespace_ids and emits both namespace identifiers", async () => {
    const captured: unknown[] = [];
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/context/resolve",
      headers: { authorization: "Bearer good" },
      payload: { ...body, space_public_ids: undefined, namespace_ids: ["Ss1"] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({
      namespace_id: "Ss1",
      space_public_id: "Ss1",
    });
    expect(captured[0]).toMatchObject({ namespaceIds: [10] });
    await app.close();
  });

  it("returns 400 for an unknown task type", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/context/resolve",
      headers: { authorization: "Bearer good" },
      payload: { space_public_ids: ["Ss1"], task: { type: "nope" } },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("returns 404 for a space outside the org", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/context/resolve",
      headers: { authorization: "Bearer good" },
      payload: { ...body, space_public_ids: ["missing"] },
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});
