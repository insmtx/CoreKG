import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { registerIndexRoutes } from "../src/interfaces/index.routes.js";
import type { PassageService } from "../src/application/passage-service.js";
import type { PassageIndexEnqueuer } from "../src/application/index-enqueuer.js";

const TOKEN = "test-internal-token";

function appWith(calls: number[], reembeds: unknown[] = [], inputs: unknown[] = []) {
  const app = createServer({
    service: "passage-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerIndexRoutes(app, {
    service: {
      buildVersion: async (input: { versionId: number }) => {
        calls.push(input.versionId);
        inputs.push(input);
        return {
          passageCount: 1,
          chunkCount: 2,
          embeddedCount: 2,
          failedCount: 0,
          profileId: 7,
        };
      },
    } as unknown as PassageService,
    enqueuer: {
      submit: async () => ({ created: true }),
      submitReembed: async (input: unknown) => {
        reembeds.push(input);
        return { created: true };
      },
    } as PassageIndexEnqueuer,
    token: TOKEN,
  });
  return app;
}

describe("index routes", () => {
  it("rejects a missing internal token", async () => {
    const app = appWith([]);
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/index/versions/5",
      payload: {},
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("builds a version with a valid token", async () => {
    const calls: number[] = [];
    const app = appWith(calls);
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/index/versions/5",
      headers: { "x-internal-token": TOKEN },
      payload: { actor_id: 3 },
    });
    expect(response.statusCode).toBe(200);
    expect(calls).toEqual([5]);
    await app.close();
  });

  it("forwards a valid chunker strategy and rejects unknown ones", async () => {
    const inputs: unknown[] = [];
    const app = appWith([], [], inputs);
    const ok = await app.inject({
      method: "POST",
      url: "/internal/v3/index/versions/5",
      headers: { "x-internal-token": TOKEN },
      payload: { chunker_version: "heading-v1" },
    });
    expect(ok.statusCode).toBe(200);
    expect(inputs).toEqual([{ versionId: 5, actorId: 0, chunkerVersion: "heading-v1" }]);
    const bad = await app.inject({
      method: "POST",
      url: "/internal/v3/index/versions/5",
      headers: { "x-internal-token": TOKEN },
      payload: { chunker_version: "nope" },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ message: "chunker_version_invalid" });
    await app.close();
  });

  it("rejects a non-numeric version id", async () => {
    const app = appWith([]);
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/index/versions/abc",
      headers: { "x-internal-token": TOKEN },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("validates reembed input", async () => {
    const app = appWith([]);
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/index/reembed",
      headers: { "x-internal-token": TOKEN },
      payload: { org_id: 1 },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("enqueues reembed with the parsed ids", async () => {
    const reembeds: unknown[] = [];
    const app = appWith([], reembeds);
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/index/reembed",
      headers: { "x-internal-token": TOKEN },
      payload: { org_id: 1, profile_id: 7 },
    });
    expect(response.statusCode).toBe(200);
    expect(reembeds).toEqual([{ orgId: 1, profileId: 7 }]);
    await app.close();
  });
});
