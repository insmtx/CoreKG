import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ARTIFACTS } from "@corekg/contracts";
import { createPluginCatalog, createServer, withTransaction, type Db } from "@corekg/framework";
import { ProfileService } from "../src/application/profile-service.js";
import type { InsertProfileInput, PipelineRepository } from "../src/application/ports.js";
import type { ContentKind, ProcessingProfile, StageSpec } from "../src/domain/profile.js";
import { registerProfileRoutes } from "../src/interfaces/profile.routes.js";
import { createPipelineModule } from "../src/module.js";

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: never) => Promise<T>) => fn({} as never),
  }),
} as unknown as Db;

const textStages = (): StageSpec[] => [
  { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
  { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "v2" } },
  { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
];

const catalog = () =>
  createPluginCatalog([
    {
      key: "parser-router",
      version: "1.0.0",
      kinds: ["parser"],
      configSchema: z.strictObject({ chain: z.array(z.string().min(1)).min(1) }),
      inputs: [ARTIFACTS.documentVersion],
      outputs: [ARTIFACTS.ir],
      supports: ["text", "excel"],
      stage: true,
    },
    {
      key: "passage.index",
      version: "1.0.0",
      kinds: ["index"],
      configSchema: z.strictObject({ chunkerVersion: z.string().min(1).optional() }),
      inputs: [ARTIFACTS.ir],
      outputs: [ARTIFACTS.passages],
      supports: ["text"],
      stage: true,
    },
    {
      key: "passage.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      configSchema: z.strictObject({}),
      inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages],
      outputs: [ARTIFACTS.publishedVersion],
      supports: ["text"],
      stage: true,
    },
    {
      key: "excel.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      configSchema: z.strictObject({}),
      inputs: [ARTIFACTS.documentVersion, ARTIFACTS.ir],
      outputs: [ARTIFACTS.publishedVersion],
      supports: ["excel"],
      stage: true,
    },
  ]);

function makeRepo(initial: ProcessingProfile[] = []) {
  const profiles = new Map(initial.map((profile) => [profile.publicId, profile]));
  let nextId = 100;
  const repo: PipelineRepository = {
    findDefaultProfile: async (namespaceId: number, contentKind: ContentKind) =>
      [...profiles.values()].find(
        (profile) =>
          profile.namespaceId === namespaceId &&
          profile.contentKind === contentKind &&
          profile.isDefault &&
          (profile.status ?? "active") === "active",
      ),
    nextProfileVersion: async (_trx: never, namespaceId: number, name: string) =>
      Math.max(
        0,
        ...[...profiles.values()]
          .filter((profile) => profile.namespaceId === namespaceId && profile.name === name)
          .map((profile) => profile.version),
      ) + 1,
    insertProfile: async (_trx: never, input: InsertProfileInput) => {
      const profile: ProcessingProfile = {
        id: ++nextId,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name: input.name,
        version: input.version,
        purpose: input.purpose,
        contentKind: input.contentKind,
        stages: input.stages,
        ...(input.corpusGovernance === undefined
          ? {}
          : { corpusGovernance: input.corpusGovernance }),
        isDefault: input.isDefault,
        status: "active",
      };
      profiles.set(profile.publicId, profile);
      return profile;
    },
    listProfiles: async (namespaceId: number) =>
      [...profiles.values()].filter((profile) => profile.namespaceId === namespaceId),
    findProfileByPublicId: async (namespaceId: number, publicId: string) => {
      const profile = profiles.get(publicId);
      return profile?.namespaceId === namespaceId ? profile : undefined;
    },
    setDefault: async (_trx: never, namespaceId: number, contentKind: ContentKind, profileId: number) => {
      for (const profile of profiles.values()) {
        if (profile.namespaceId === namespaceId && profile.contentKind === contentKind) {
          profile.isDefault = profile.id === profileId;
        }
      }
    },
  } as unknown as PipelineRepository;
  return { repo, profiles };
}

const seededProfile = (
  overrides: Partial<ProcessingProfile> = {},
): ProcessingProfile => ({
  id: 1,
  publicId: "p1",
  orgId: 1,
  namespaceId: 2,
  name: "default",
  version: 1,
  purpose: "custom",
  contentKind: "text",
  stages: textStages(),
  isDefault: false,
  status: "active",
  ...overrides,
});

const routeDeps = (
  service: ProfileService,
  authorizer: { require: () => Promise<void> } = { require: async () => {} },
) => ({
  service,
  authenticator: {
    authenticate: async () => {},
    principalOf: () => ({ kind: "user" as const, userId: 1, orgId: 1 }),
  },
  spaces: {
    resolve: async () => [2],
    publicIds: async () => new Map([[2, "sp1"]]),
  },
  authorizer,
});

describe("ProfileService", () => {
  it("rejects invalid stages on create", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: makeRepo().repo,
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
    ).rejects.toThrow(/profile_invalid: unknown plugin/);
  });

  it("creates a profile with default document_ingestion purpose and exposes effective default", async () => {
    const state = makeRepo();
    const service = new ProfileService({ db: fakeDb, repository: state.repo, catalog: catalog() });
    const created = await service.create({
      orgId: 1,
      namespaceId: 2,
      actorId: 3,
      name: "default",
      contentKind: "text",
      stages: textStages(),
    });
    expect(created.purpose).toBe("document_ingestion");
    expect(created.isDefault).toBe(true);
    await expect(service.effective(2, "text")).resolves.toMatchObject({
      publicId: created.publicId,
      purpose: "document_ingestion",
    });
    await withTransaction(fakeDb, async () => undefined);
  });

  it("persists an explicit purpose on create", async () => {
    const service = new ProfileService({
      db: fakeDb,
      repository: makeRepo().repo,
      catalog: catalog(),
    });
    const created = await service.create({
      orgId: 1,
      namespaceId: 2,
      actorId: 3,
      name: "parse-only",
      contentKind: "text",
      purpose: "document_parsing",
      stages: [
        { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
      ],
    });
    expect(created.purpose).toBe("document_parsing");
  });

  it("createVersion preserves existing purpose when omitted and accepts an override", async () => {
    const existing = seededProfile();
    const state = makeRepo([existing]);
    const service = new ProfileService({ db: fakeDb, repository: state.repo, catalog: catalog() });
    const preserved = await service.createVersion({
      orgId: 1,
      namespaceId: 2,
      actorId: 3,
      publicId: "p1",
      stages: textStages(),
    });
    expect(preserved.purpose).toBe("custom");
    const overridden = await service.createVersion({
      orgId: 1,
      namespaceId: 2,
      actorId: 3,
      publicId: "p1",
      purpose: "document_ingestion",
      stages: textStages(),
    });
    expect(overridden.purpose).toBe("document_ingestion");
  });

  it("activates without plugin gates and validates catalog contracts", async () => {
    const valid = seededProfile({ purpose: "document_ingestion" });
    const state = makeRepo([valid]);
    const service = new ProfileService({ db: fakeDb, repository: state.repo, catalog: catalog() });
    await expect(service.activate({ orgId: 1, namespaceId: 2, publicId: "p1" })).resolves.toMatchObject({
      publicId: "p1",
      isDefault: true,
    });
    const invalid = seededProfile({
      publicId: "p2",
      purpose: "document_ingestion",
      stages: [
        { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
      ],
    });
    const invalidState = makeRepo([invalid]);
    const invalidService = new ProfileService({
      db: fakeDb,
      repository: invalidState.repo,
      catalog: catalog(),
    });
    await expect(
      invalidService.activate({ orgId: 1, namespaceId: 2, publicId: "p2" }),
    ).rejects.toThrow(/profile_invalid:.*published_version/);
  });

  it("rejects cross-space access with 403", async () => {
    const app = createServer({
      service: "pipeline-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerProfileRoutes(
      app,
      routeDeps(
        new ProfileService({ db: fakeDb, repository: makeRepo().repo, catalog: catalog() }),
        {
          require: async () => {
            throw new (await import("@corekg/framework")).AppError("forbidden", 403, "forbidden");
          },
        },
      ),
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/processing-profiles",
      payload: {
        namespace_id: "sp1",
        name: "default",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
          { kind: "index", plugin: "passage.index@1.0.0", config: {} },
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
    registerProfileRoutes(
      app,
      routeDeps(
        new ProfileService({ db: fakeDb, repository: makeRepo().repo, catalog: catalog() }),
      ),
    );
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

  it("writes profiles through routes without plugin gates and returns purpose", async () => {
    const existing = seededProfile({ purpose: "document_parsing" });
    const state = makeRepo([existing]);
    const app = createServer({
      service: "pipeline-purpose-route-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerProfileRoutes(
      app,
      routeDeps(new ProfileService({ db: fakeDb, repository: state.repo, catalog: catalog() })),
    );
    const created = await app.inject({
      method: "POST",
      url: "/v3/processing-profiles",
      payload: {
        namespace_id: "sp1",
        name: "parse-only",
        content_kind: "text",
        purpose: "document_parsing",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
        ],
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      purpose: "document_parsing",
      namespace_id: "sp1",
      is_default: true,
    });
    const version = await app.inject({
      method: "PUT",
      url: "/v3/processing-profiles/p1",
      payload: {
        namespace_id: "sp1",
        purpose: "custom",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
          { kind: "index", plugin: "passage.index@1.0.0", config: {} },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
      },
    });
    expect(version.statusCode).toBe(200);
    expect(version.json()).toMatchObject({ purpose: "custom" });
    const listed = await app.inject({
      method: "GET",
      url: "/v3/processing-profiles?namespace_id=sp1",
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ purpose: "document_parsing" })]),
    });
    await app.close();
  });

  it("preserves purpose on PUT omission and allows explicit override", async () => {
    const existing = seededProfile({ purpose: "document_parsing" });
    const state = makeRepo([existing]);
    const app = createServer({
      service: "pipeline-purpose-put-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerProfileRoutes(
      app,
      routeDeps(new ProfileService({ db: fakeDb, repository: state.repo, catalog: catalog() })),
    );
    const preserved = await app.inject({
      method: "PUT",
      url: "/v3/processing-profiles/p1",
      payload: {
        namespace_id: "sp1",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
        ],
      },
    });
    expect(preserved.statusCode).toBe(200);
    expect(preserved.json()).toMatchObject({ purpose: "document_parsing" });
    const overridden = await app.inject({
      method: "PUT",
      url: "/v3/processing-profiles/p1",
      payload: {
        namespace_id: "sp1",
        purpose: "custom",
        stages: [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["plaintext"] } },
          { kind: "index", plugin: "passage.index@1.0.0", config: {} },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
      },
    });
    expect(overridden.statusCode).toBe(200);
    expect(overridden.json()).toMatchObject({ purpose: "custom" });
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
