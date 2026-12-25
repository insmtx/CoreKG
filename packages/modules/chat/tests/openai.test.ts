import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import { registerOpenAiRoutes } from "../src/interfaces/openai.routes.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";
import { serviceWith } from "./support/chat-fixture.js";

function appWith(model = new FakeChatModel()) {
  const { service } = serviceWith(model);
  const app = createServer({
    service: "openai-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerOpenAiRoutes(app, {
    service,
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
        if (publicIds.includes("Forbidden")) {
          throw new AppError("not_found", 404, "space_not_found");
        }
        return publicIds.map(() => 10);
      },
      publicIds: async () => new Map([[10, "Ss1"]]),
    },
    authorizer: { require: async () => undefined },
    tables: fakeExcel.tables,
  });
  return app;
}

describe("OpenAI compatible completions", () => {
  it("returns a chat.completion with references for a space-scoped ask", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/chat/completions",
      headers: { authorization: "Bearer good" },
      payload: {
        model: "corekg",
        messages: [{ role: "user", content: "退货政策？" }],
        namespace_ids: ["Ss1"],
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      object: "chat.completion",
      model: "corekg",
      usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
    });
    expect(body.choices).toEqual([
      { index: 0, message: { role: "assistant", content: "answer[1]" }, finish_reason: "stop" },
    ]);
    expect(body.references).toHaveLength(1);
    expect(body).not.toHaveProperty("org_id");
    await app.close();
  });

  it("accepts namespace_ids for a scoped ask", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/chat/completions",
      headers: { authorization: "Bearer good" },
      payload: {
        messages: [{ role: "user", content: "退货政策？" }],
        namespace_ids: ["Ss1"],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().references).toHaveLength(1);
    await app.close();
  });

  it("falls back to direct when no space is given", async () => {
    const model = new FakeChatModel();
    const app = appWith(model);
    const response = await app.inject({
      method: "POST",
      url: "/v3/chat/completions",
      headers: { authorization: "Bearer good" },
      payload: { messages: [{ role: "user", content: "hello" }], namespace_ids: [] },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { references: unknown[] }).references).toEqual([]);
    expect(model.chatCalls[0]!.messages[0]!.role).toBe("system");
    expect(model.chatCalls[0]!.messages[0]!.content).toContain("通用对话助手");
    expect(model.chatCalls[0]!.messages[1]).toEqual({ role: "user", content: "hello" });
    await app.close();
  });

  it("rejects a request without a user message", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/chat/completions",
      headers: { authorization: "Bearer good" },
      payload: { messages: [{ role: "system", content: "hi" }] },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("returns 404 when the credential cannot reach a space", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/chat/completions",
      headers: { authorization: "Bearer good" },
      payload: {
        messages: [{ role: "user", content: "hi" }],
        namespace_ids: ["Forbidden"],
      },
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("streams completion chunks, puts references last and sends [DONE] once", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "POST",
      url: "/v3/chat/completions",
      headers: { authorization: "Bearer good" },
      payload: {
        messages: [{ role: "user", content: "hi" }],
        namespace_ids: ["Ss1"],
        stream: true,
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.payload;
    expect(body.match(/chat\.completion\.chunk/g)).toHaveLength(3);
    expect(body.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(body.indexOf('"references"')).toBeGreaterThan(body.indexOf('"content":"ans"'));
    expect(body.trimEnd().endsWith("data: [DONE]")).toBe(true);
    await app.close();
  });
});
