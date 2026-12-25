import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginCatalog, createServer, withTransaction, type Db } from "@corekg/framework";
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

const catalog = () =>
  createPluginCatalog([
    {
      key: "parser-router",
      version: "1.0.0",
      kinds: ["parser"],
      configSchema: z.strictObject({ chain: z.array(z.string()).min(1) }),
      inputs: [
        {
          key: "source",
          type: "corekg.source",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      outputs: [
        {
          key: "ir",
          type: "corekg.document.ir",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      supports: ["text"],
    },
    {
      key: "passage.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      configSchema: z.strictObject({}),
      inputs: [
        {
          key: "passages",
          type: "corekg.passages",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      outputs: [],
      supports: ["text", "excel"],
    },
  ]);

describe("ProfileService", () => {
  it("rejects invalid stages on create", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: fakeRepo,
      catalog: createPluginCatalog(),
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
    const service = new ProfileService({ db: fakeDb, repository: fakeRepo, catalog: catalog() });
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
    const app = createServer({
      service: "pipeline-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerProfileRoutes(app, {
      service: new ProfileService({ db: fakeDb, repository: fakeRepo, catalog: catalog() }),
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
        namespace_id: "sp1",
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

  it("rejects invalid profile route bodies with 400", async () => {
    const app = createServer({
      service: "pipeline-validation-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerProfileRoutes(app, {
      service: new ProfileService({ db: fakeDb, repository: fakeRepo, catalog: catalog() }),
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
      },
      spaces: {
        resolve: async () => [2],
        publicIds: async () => new Map([[2, "sp1"]]),
      },
      authorizer: { require: async () => {} },
    });
    const create = await app.inject({
      method: "POST",
      url: "/v3/processing-profiles",
      payload: { namespace_id: "sp1", name: "x", stages: [] },
    });
    expect(create.statusCode).toBe(400);
    const version = await app.inject({
      method: "PUT",
      url: "/v3/processing-profiles/p1",
      payload: { namespace_id: "sp1", stages: [{ kind: "source", plugin: "x@1", config: {} }] },
    });
    expect(version.statusCode).toBe(400);
    await app.close();
  });

  it("returns 409 when processing.workflow is disabled for profile writes", async () => {
    const app = createServer({
      service: "pipeline-gate-route-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerProfileRoutes(app, {
      service: new ProfileService({ db: fakeDb, repository: fakeRepo, catalog: catalog() }),
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
      },
      spaces: {
        resolve: async () => [2],
        publicIds: async () => new Map([[2, "sp1"]]),
      },
      authorizer: { require: async () => {} },
      gate: {
        isEnabled: async () => false,
        isAnyEnabled: async () => false,
        requireEnabled: async (_ns: number, key: string) => {
          const { AppError } = await import("@corekg/framework");
          throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
        },
      },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/processing-profiles",
      payload: {
        namespace_id: "sp1",
        name: "default",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ message: "plugin_disabled:processing.workflow" });
    await app.close();
  });

  it("skips route registration when pipeline is disabled", () => {
    const module = createPipelineModule({
      catalog: createPluginCatalog(),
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
