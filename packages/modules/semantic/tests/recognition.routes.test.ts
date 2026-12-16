import { describe, expect, it } from "vitest";
import { allowAllPluginGate, AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import {
  RecognitionService,
  type RecognitionGateway,
} from "../src/application/recognition-service.js";
import { registerRecognitionRoutes } from "../src/interfaces/recognition.routes.js";
import type { Authenticator, NamespaceDirectory } from "../src/interfaces/http.js";

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const namespaceDirectory: NamespaceDirectory = {
  resolve: async (_orgId, ids) => ids.map(() => 2),
};

function server(gateway: RecognitionGateway, gate: NamespacePluginGate = allowAllPluginGate) {
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerRecognitionRoutes(app, {
    recognitions: new RecognitionService(gateway),
    authenticator,
    namespaceDirectory,
    gate,
  });
  return app;
}

describe("POST /v3/recognitions", () => {
  it("returns recognized graph entity types", async () => {
    const app = server({
      chat: async () => ({
        content: JSON.stringify({
          items: [{ name: "Material", description: "材料", properties: [] }],
        }),
      }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "Material 材料", namespace_id: "ns1" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ name: "Material", description: "材料", properties: [] }],
    });
    await app.close();
  });

  it("rejects blank input and unknown fields with 400", async () => {
    const app = server({ chat: async () => ({ content: '{"items":[]}' }) });
    const blank = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "   ", namespace_id: "ns1" },
    });
    expect(blank.statusCode).toBe(400);
    const typo = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "x", namespace_id: "ns1", scence: "y" },
    });
    expect(typo.statusCode).toBe(400);
    const unknownScene = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "other", input: "x", namespace_id: "ns1" },
    });
    expect(unknownScene.statusCode).toBe(400);
    const tooLong = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "x".repeat(20_001), namespace_id: "ns1" },
    });
    expect(tooLong.statusCode).toBe(400);
    await app.close();
  });

  it("rejects a missing namespace_id with 400 before calling the model", async () => {
    let chats = 0;
    const app = server({
      chat: async () => {
        chats += 1;
        return { content: '{"items":[]}' };
      },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "x" },
    });
    expect(response.statusCode).toBe(400);
    expect(chats).toBe(0);
    await app.close();
  });

  it("surfaces invalid model output as 502", async () => {
    const app = server({ chat: async () => ({ content: "oops" }) });
    const response = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "x", namespace_id: "ns1" },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ code: "recognition_invalid_output" });
    await app.close();
  });

  it("blocks recognition for a namespace whose semantic.graph plugin is disabled", async () => {
    const disabled: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async (_ns, key) => {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      },
    };
    const app = server({ chat: async () => ({ content: '{"items":[]}' }) }, disabled);
    const response = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "x", namespace_id: "ns1" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:semantic.graph",
    });
    await app.close();
  });
});
