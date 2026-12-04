import { describe, expect, it } from "vitest";
import { AppError, createServer, type Db } from "@corekg/framework";
import { createChatModule } from "../src/module.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";
import { contextWith } from "./support/chat-fixture.js";

function app() {
  return createServer({
    service: "chat-api-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
}

const config = {
  service: "chat-api-test",
  host: "127.0.0.1",
  port: 0,
  env: "test" as const,
  logLevel: "silent" as const,
};

function module() {
  return createChatModule({
    gateway: new FakeChatModel(),
    context: contextWith(),
    excel: fakeExcel,
    authenticator: {
      async authenticate(request) {
        if (request.headers.authorization !== "Bearer good") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ kind: "user", userId: 2, orgId: 1 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) => publicIds.map(() => 10),
      publicIds: async () => new Map([[10, "Ss1"]]),
    },
    authorizer: { require: async () => undefined },
  });
}

describe("chat module wiring", () => {
  it("requires a bearer token on every chat route", async () => {
    const server = app();
    module().register?.(server, { config, logger: server.log, db: {} as Db });
    const response = await server.inject({
      method: "POST",
      url: "/v3/chat/sessions",
      payload: { space_public_ids: ["Ss1"] },
    });
    expect(response.statusCode).toBe(401);
    await server.close();
  });

  it("reports streaming in health without probing upstream", async () => {
    const server = app();
    module().register?.(server, { config, logger: server.log, db: {} as Db });
    const response = await server.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ chat: { streaming: true } });
    await server.close();
  });

  it("registers no route when the database is absent", async () => {
    const server = app();
    module().register?.(server, { config, logger: server.log });
    const response = await server.inject({
      method: "POST",
      url: "/v3/chat/sessions",
      headers: { authorization: "Bearer good" },
      payload: { space_public_ids: ["Ss1"] },
    });
    expect(response.statusCode).toBe(404);
    const health = await server.inject({ method: "GET", url: "/healthz" });
    expect(health.json()).not.toHaveProperty("chat");
    await server.close();
  });
});
