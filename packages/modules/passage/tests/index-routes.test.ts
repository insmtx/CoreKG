import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { registerIndexRoutes } from "../src/interfaces/index.routes.js";
import type { PassageService } from "../src/application/passage-service.js";
import type { PassageIndexEnqueuer } from "../src/application/index-enqueuer.js";
import type { PassageIndexEvolutionService } from "../src/application/index-evolution-service.js";

const TOKEN = "test-internal-token";

function appWith(
  calls: number[],
  reembeds: unknown[] = [],
  inputs: unknown[] = [],
  evolution: {
    status?: (input: unknown) => Promise<{
      targetChunkerVersion: string;
      totalVersions: number;
      staleVersions: number;
      byChunkerVersion: Array<{ chunkerVersion: string; versions: number }>;
    }>;
    rebuild?: (input: unknown) => Promise<{
      targetChunkerVersion: string;
      scanned: number;
      enqueued: number;
      alreadyQueued: number;
      nextCursor: number | null;
    }>;
  } = {},
) {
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
    evolution: {
      status:
        evolution.status ??
        (async () => ({
          targetChunkerVersion: "v3",
          totalVersions: 2,
          staleVersions: 1,
          byChunkerVersion: [
            { chunkerVersion: "heading-v1", versions: 1 },
            { chunkerVersion: "v3", versions: 1 },
          ],
        })),
      rebuild:
        evolution.rebuild ??
        (async () => ({
          targetChunkerVersion: "v3",
          scanned: 1,
          enqueued: 1,
          alreadyQueued: 0,
          nextCursor: null,
        })),
    } as unknown as PassageIndexEvolutionService,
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

  it("reports chunker version status with filters", async () => {
    const statusInputs: unknown[] = [];
    const app = appWith([], [], [], {
      status: async (input) => {
        statusInputs.push(input);
        return {
          targetChunkerVersion: "v3",
          totalVersions: 2,
          staleVersions: 1,
          byChunkerVersion: [
            { chunkerVersion: "heading-v1", versions: 1 },
            { chunkerVersion: "v3", versions: 1 },
          ],
        };
      },
    });
    const response = await app.inject({
      method: "GET",
      url: "/internal/v3/index/chunker-status?org_id=1&namespace_id=2&chunker_version=v3",
      headers: { "x-internal-token": TOKEN },
    });
    expect(response.statusCode).toBe(200);
    expect(statusInputs).toEqual([{ orgId: 1, namespaceId: 2, chunkerVersion: "v3" }]);
    expect(response.json()).toEqual({
      target_chunker_version: "v3",
      total_versions: 2,
      stale_versions: 1,
      by_chunker_version: [
        { chunker_version: "heading-v1", versions: 1 },
        { chunker_version: "v3", versions: 1 },
      ],
    });
    const invalid = await app.inject({
      method: "GET",
      url: "/internal/v3/index/chunker-status?org_id=abc",
      headers: { "x-internal-token": TOKEN },
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });

  it("enqueues stale chunker rebuild batches with pagination input", async () => {
    const rebuildInputs: unknown[] = [];
    const app = appWith([], [], [], {
      rebuild: async (input) => {
        rebuildInputs.push(input);
        return {
          targetChunkerVersion: "v3",
          scanned: 2,
          enqueued: 1,
          alreadyQueued: 1,
          nextCursor: 9,
        };
      },
    });
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/index/rebuild",
      headers: { "x-internal-token": TOKEN },
      payload: {
        org_id: 1,
        namespace_id: 2,
        chunker_version: "v3",
        limit: 2,
        after_version_id: 5,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(rebuildInputs).toEqual([
      {
        orgId: 1,
        namespaceId: 2,
        chunkerVersion: "v3",
        limit: 2,
        afterVersionId: 5,
      },
    ]);
    expect(response.json()).toEqual({
      target_chunker_version: "v3",
      scanned: 2,
      enqueued: 1,
      already_queued: 1,
      next_cursor: 9,
    });
    const invalid = await app.inject({
      method: "POST",
      url: "/internal/v3/index/rebuild",
      headers: { "x-internal-token": TOKEN },
      payload: { limit: 0 },
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });
});
