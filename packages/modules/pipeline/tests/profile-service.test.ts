import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginRegistry, createServer, withTransaction, type Db } from "@corekg/framework";
import { ProfileService } from "../src/application/profile-service.js";
import type { PipelineRepository } from "../src/application/ports.js";
import { registerProfileRoutes } from "../src/interfaces/profile.routes.js";
import { createPipelineModule } from "../src/module.js";

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: never) => Promise<T>) => fn({} as never),
  }),
} as unknown as Db;

const fakeRepo = {
  findDefaultProfile: async () => undefined,
  nextProfileVersion: async () => 1,
  insertProfile: async (_trx: unknown, input: Record<string, unknown>) => ({
    id: 1,
    publicId: "p1",
    orgId: input.orgId,
    namespaceId: input.namespaceId,
    spaceId: input.namespaceId,
    name: input.name,
    version: input.version,
    contentKind: input.contentKind,
    stages: input.stages,
    isDefault: input.isDefault,
  }),
  listProfiles: async () => [],
  findProfileByPublicId: async () => undefined,
  setDefault: async () => {},
} as unknown as PipelineRepository;

describe("ProfileService", () => {
  it("rejects invalid stages on create", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: fakeRepo,
      registry: createPluginRegistry(),
    });
    await expect(
      service.create({
        orgId: 1,
        namespaceId: 2,
        actorId: 3,
        name: "default",
        contentKind: "text",
        stages: [{ kind: "parser", plugin: "nope@1", config: {} }],
      }),
    ).rejects.toThrow();
  });

  it("creates a profile and exposes effective default", async () => {
    const registry = createPluginRegistry();
    registry.register(
      {
        name: "parser-router",
        version: "1.0.0",
        kind: "parser",
        configSchema: z.object({ chain: z.array(z.string()).min(1) }),
        inputs: ["source"],
        outputs: ["ir"],
        supports: ["text"],
      },
      { handle: async () => {} },
    );
    registry.register(
      {
        name: "passage.publish",
        version: "1.0.0",
        kind: "publisher",
        configSchema: z.object({}),
        inputs: ["passages"],
        outputs: [],
        supports: ["text", "excel"],
      },
      { handle: async () => {} },
    );
    const service = new ProfileService({ db: fakeDb, repository: fakeRepo, registry });
    const created = await service.create({
      orgId: 1,
      namespaceId: 2,
      actorId: 3,
      name: "default",
      contentKind: "text",
      stages: [
        { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
        { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
      ],
    });
    expect(created.isDefault).toBe(true);
    await expect(service.effective(2, "text")).resolves.toBeUndefined();
    await withTransaction(fakeDb, async () => undefined);
  });

  it("rejects cross-space access with 403", async () => {
    const registry = createPluginRegistry();
    registry.register(
      {
        name: "parser-router",
        version: "1.0.0",
        kind: "parser",
        configSchema: z.object({ chain: z.array(z.string()).min(1) }),
        inputs: ["source"],
        outputs: ["ir"],
        supports: ["text"],
      },
      { handle: async () => {} },
    );
    registry.register(
      {
        name: "passage.publish",
        version: "1.0.0",
        kind: "publisher",
        configSchema: z.object({}),
        inputs: ["passages"],
        outputs: [],
        supports: ["text", "excel"],
      },
      { handle: async () => {} },
    );
    const app = createServer({
      service: "pipeline-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerProfileRoutes(app, {
      service: new ProfileService({ db: fakeDb, repository: fakeRepo, registry }),
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
      },
      spaces: {
        resolve: async (_org, ids) => ids.map(() => 2),
        publicIds: async () => new Map([[2, "sp1"]]),
      },
      authorizer: {
        require: async () => {
          throw new (await import("@corekg/framework")).AppError("forbidden", 403, "forbidden");
        },
      },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/processing-profiles",
      payload: {
        space_id: "sp1",
        name: "default",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
      },
    });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it("skips route registration when pipeline is disabled", () => {
    const module = createPipelineModule({
      registry: createPluginRegistry(),
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
      },
      spaces: { resolve: async () => [1], publicIds: async () => new Map() },
      authorizer: { require: async () => {} },
      env: {},
    });
    const app = createServer({
      service: "pipeline-disabled-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    module.register?.(app, {
      config: { service: "x", host: "127.0.0.1", port: 0, env: "test", logLevel: "silent" },
      logger: app.log,
      db: fakeDb,
    });
    expect(app.hasRoute({ method: "GET", url: "/v3/processing-profiles" })).toBe(false);
  });
});
