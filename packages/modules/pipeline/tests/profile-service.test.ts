import { describe, expect, it } from "vitest";
import { AppError, createPluginRegistry, createServer, type Db } from "@corekg/framework";
import { ProfileService } from "../src/application/profile-service.js";
import { registerProfileRoutes } from "../src/interfaces/profile.routes.js";
import type { PipelineRepository, Trx } from "../src/application/ports.js";
import type { ProcessingProfile, StageSpec } from "../src/domain/profile.js";

const fakeDb = {
  transaction: () => ({ execute: (fn: (trx: Trx) => Promise<unknown>) => fn({} as Trx) }),
} as unknown as Db;

function registry() {
  const r = createPluginRegistry();
  r.register({ name: "parser-router", version: "1.0.0", kind: "parser", configSchema: undefined, inputs: ["source"], outputs: ["ir"], supports: ["text", "excel"] }, { handle: async () => {} });
  r.register({ name: "passage.index", version: "1.0.0", kind: "index", configSchema: undefined, inputs: ["ir"], outputs: ["passages"], supports: ["text"] }, { handle: async () => {} });
  r.register({ name: "document.publish", version: "1.0.0", kind: "publisher", configSchema: undefined, inputs: ["passages"], outputs: [], supports: ["text", "excel"] }, { handle: async () => {} });
  return r;
}

const textStages: StageSpec[] = [
  { kind: "parser", plugin: "parser-router@1.0.0", config: {} },
  { kind: "index", plugin: "passage.index@1.0.0", config: {} },
  { kind: "publisher", plugin: "document.publish@1.0.0", config: {} },
];

function fakeRepository() {
  const profiles: ProcessingProfile[] = [];
  const calls = { lookups: 0 };
  let nextId = 1;
  const repository = {
    async insertProfile(_trx: Trx, input: Parameters<PipelineRepository["insertProfile"]>[1]) {
      nextId += 1;
      const profile: ProcessingProfile = {
        id: nextId,
        publicId: `p${nextId}`,
        orgId: input.orgId,
        spaceId: input.spaceId,
        name: input.name,
        version: input.version,
        contentKind: input.contentKind,
        stages: input.stages,
        isDefault: input.isDefault,
      };
      profiles.push(profile);
      return profile;
    },
    async findProfileByPublicId(spaceId: number, publicId: string) {
      calls.lookups += 1;
      return profiles.find((p) => p.spaceId === spaceId && p.publicId === publicId);
    },
    async findDefaultProfile(spaceId: number, contentKind: ProcessingProfile["contentKind"]) {
      return profiles.find(
        (p) => p.spaceId === spaceId && p.contentKind === contentKind && p.isDefault,
      );
    },
    async listProfiles(spaceId: number) {
      return profiles.filter((p) => p.spaceId === spaceId);
    },
    async nextProfileVersion(_trx: Trx, spaceId: number, name: string) {
      const versions = profiles
        .filter((p) => p.spaceId === spaceId && p.name === name)
        .map((p) => p.version);
      return Math.max(0, ...versions) + 1;
    },
    async setDefault(
      _trx: Trx,
      spaceId: number,
      contentKind: ProcessingProfile["contentKind"],
      profileId: number,
    ) {
      for (const p of profiles) {
        if (p.spaceId === spaceId && p.contentKind === contentKind) {
          p.isDefault = p.id === profileId;
        }
      }
    },
  } as unknown as PipelineRepository;
  return { repository, profiles, calls };
}

function setup() {
  const { repository, profiles, calls } = fakeRepository();
  const service = new ProfileService({ db: fakeDb, repository, registry: registry() });
  return { service, repository, profiles, calls };
}

const spaces = {
  resolve: async (_orgId: number, publicIds: string[]) =>
    publicIds.filter((publicId) => publicId === "sp1").map(() => 2),
  publicIds: async (_orgId: number, ids: number[]) =>
    new Map(ids.filter((id) => id === 2).map((id) => [id, "sp1"])),
};

describe("ProfileService", () => {
  it("rejects invalid stages on create", async () => {
    const { service } = setup();
    await expect(
      service.create({
        orgId: 1,
        spaceId: 2,
        actorId: 3,
        name: "default",
        contentKind: "text",
        stages: [{ kind: "parser", plugin: "nope@1", config: {} }],
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("rejects empty stages, empty name and unknown content kind", async () => {
    const { service } = setup();
    const base = { orgId: 1, spaceId: 2, actorId: 3, name: "default", stages: textStages };
    await expect(service.create({ ...base, contentKind: "text", stages: [] })).rejects.toMatchObject({ status: 400 });
    await expect(service.create({ ...base, contentKind: "text", name: " " })).rejects.toMatchObject({ status: 400 });
    await expect(
      service.create({ ...base, contentKind: "pdf" as never }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("makes the first profile the default and later ones not", async () => {
    const { service, profiles } = setup();
    const first = await service.create({
      orgId: 1, spaceId: 2, actorId: 3, name: "default", contentKind: "text", stages: textStages,
    });
    const second = await service.create({
      orgId: 1, spaceId: 2, actorId: 3, name: "strict", contentKind: "text", stages: textStages,
    });
    expect(first).toMatchObject({ version: 1, isDefault: true });
    expect(second).toMatchObject({ version: 1, isDefault: false });
    expect(profiles.filter((p) => p.isDefault)).toHaveLength(1);
  });

  it("creates a new version without flipping the default", async () => {
    const { service } = setup();
    const first = await service.create({
      orgId: 1, spaceId: 2, actorId: 3, name: "default", contentKind: "text", stages: textStages,
    });
    const version = await service.createVersion({
      spaceId: 2, actorId: 3, publicId: first.publicId, stages: textStages,
    });
    expect(version).toMatchObject({ name: "default", version: 2, contentKind: "text", isDefault: false });
    expect((await service.effective(2, "text"))?.publicId).toBe(first.publicId);
  });

  it("activate moves the default and effective follows it", async () => {
    const { service } = setup();
    const first = await service.create({
      orgId: 1, spaceId: 2, actorId: 3, name: "default", contentKind: "text", stages: textStages,
    });
    const second = await service.create({
      orgId: 1, spaceId: 2, actorId: 3, name: "strict", contentKind: "text", stages: textStages,
    });
    await service.activate(2, second.publicId);
    expect((await service.effective(2, "text"))?.publicId).toBe(second.publicId);
    expect((await service.get(2, first.publicId)).isDefault).toBe(false);
  });

  it("returns undefined from effective when no default exists, and 404 from get", async () => {
    const { service } = setup();
    await expect(service.effective(2, "text")).resolves.toBeUndefined();
    await expect(service.get(2, "missing")).rejects.toMatchObject({ status: 404 });
  });

  it("maps a default/version unique violation to 409", async () => {
    const { service, repository } = setup();
    repository.insertProfile = async () => {
      throw Object.assign(new Error("duplicate key"), { code: "23505" });
    };
    await expect(
      service.create({
        orgId: 1, spaceId: 2, actorId: 3, name: "default", contentKind: "text", stages: textStages,
      }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("validates profile bodies at the route boundary", async () => {
    const { service } = setup();
    const app = createServer({
      service: "pipeline-route-test", host: "127.0.0.1", port: 0, env: "test", logLevel: "silent",
    });
    registerProfileRoutes(app, {
      service,
      spaces,
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 3, orgId: 1 }),
      },
      authorizer: { require: async () => {} },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/spaces/sp1/profiles",
      payload: { name: "default", content_kind: "text", stages: [] },
    });
    expect(response.statusCode).toBe(400);
    const unknownSpace = await app.inject({
      method: "GET",
      url: "/v3/spaces/other/profiles/p1",
    });
    expect(unknownSpace.statusCode).toBe(404);
    await app.close();
  });

  it("denies cross-space access before the service is called", async () => {
    const { service, calls } = setup();
    const app = createServer({
      service: "pipeline-route-test", host: "127.0.0.1", port: 0, env: "test", logLevel: "silent",
    });
    registerProfileRoutes(app, {
      service,
      spaces,
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 3, orgId: 1 }),
      },
      authorizer: {
        require: async () => {
          throw new AppError("forbidden", 403, "forbidden");
        },
      },
    });
    const response = await app.inject({ method: "GET", url: "/v3/spaces/sp1/profiles/p1" });
    expect(response.statusCode).toBe(403);
    expect(calls.lookups).toBe(0);
    await app.close();
  });
});
