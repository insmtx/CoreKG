import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { EntityRepository, EntityTransactions, OntologyPort } from "../src/application/ports.js";
import { EntityService, type AddAliasInput } from "../src/application/entity-service.js";
import { EntityOperationService } from "../src/application/entity-operation-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { normalizeEntityName, type Entity, type EntityAlias } from "../src/domain/entity.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEntityOperationTransactions } from "../src/infrastructure/postgres-entity-operation.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { registerEntityRoutes } from "../src/interfaces/entity.routes.js";
import { registerGraphRoutes } from "../src/interfaces/graph.routes.js";
import type { GraphImportService } from "../src/application/graph-import-service.js";
import type { GraphOntologyService } from "../src/application/graph-ontology-service.js";
import type { GraphService } from "../src/application/graph-service.js";
import type { RelationService } from "../src/application/relation-service.js";
import type { Authenticator, Authorizer, NamespaceDirectory } from "../src/interfaces/http.js";
import { dbAuthority, fakeAuthority, fakeCtx, spaceReader, testAuthority } from "./support/acl.js";
import type { GraphReadContextAuthority } from "@corekg/permission";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph, createNamespaceInOrg, type BoundGraphFixture } from "./support/fixtures.js";
import { seedAlias } from "./support/operation-seeds.js";
import { fakeSnapshots } from "./support/snapshots.js";
import { PostgresOutboxWriter, type Db } from "@corekg/framework";

// ---------------------------------------------------------------------------
// fake repository unit tests
// ---------------------------------------------------------------------------

const ontology: OntologyPort = {
  resolveClass: async (_ns, ref) =>
    ref.name === "Person" || ref.classId === 10
      ? { classId: 10, classKey: "person", eovId: 100 }
      : undefined,
  resolveRelationType: async () => undefined,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
  resolveFactProperty: async () => ({ propertyId: 7, propertyKey: "age", eovId: 100 }),
  boundEovId: async () => 100,
  effectiveView: async () => undefined,
};

function entityRow(id: number, overrides: Partial<Entity> = {}): Entity {
  return {
    id,
    publicId: `ent${id}`,
    orgId: 1,
    namespaceId: 2,
    classId: 10,
    classKey: "person",
    className: "Person",
    canonicalName: `Entity ${id}`,
    normalizedName: `entity ${id}`,
    properties: {},
    visibility: "space",
    mergedInto: null,
    mergedIntoPublicId: null,
    version: 1,
    status: "published",
    confidence: null,
    ...overrides,
  };
}

function fakeStore(seed: Entity[] = []) {
  const entities = [...seed];
  const aliases: EntityAlias[] = [];
  const published: EventEnvelope[] = [];
  let nextId = 100;
  let nextAliasId = 500;
  const repo: EntityRepository = {
    async findByNaturalKey({ namespaceId, classId, normalizedName }) {
      return entities.find(
        (e) =>
          e.namespaceId === namespaceId &&
          e.classId === classId &&
          e.normalizedName === normalizedName &&
          e.mergedInto === null,
      );
    },
    async findById(id) {
      return entities.find((e) => e.id === id);
    },
    async findByPublicId(orgId, publicId) {
      return entities.find((e) => e.orgId === orgId && e.publicId === publicId);
    },
    async insert(input) {
      nextId += 1;
      const created = entityRow(nextId, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        classId: input.classId,
        classKey: input.classKey,
        canonicalName: input.canonicalName,
        normalizedName: input.normalizedName,
        properties: input.properties,
        visibility: input.visibility,
        status: input.status,
        confidence: input.confidence,
      });
      entities.push(created);
      return created;
    },
    async update(input) {
      const index = entities.findIndex((e) => e.id === input.id);
      if (index === -1) return undefined;
      const next: Entity = {
        ...entities[index]!,
        canonicalName: input.canonicalName,
        normalizedName: input.normalizedName,
        properties: input.properties,
        version: entities[index]!.version + 1,
      };
      entities[index] = next;
      return next;
    },
    async setStatus() {
      return undefined;
    },
    async list() {
      return { items: entities, nextCursor: null };
    },
    async listAliases(entityId) {
      return aliases.filter((a) => a.entityId === entityId);
    },
    async findAliasByPublicId(orgId, publicId) {
      return aliases.find((a) => a.orgId === orgId && a.publicId === publicId);
    },
    async findAliasByNormalized(namespaceId, normalizedAlias) {
      return aliases.find((a) => a.namespaceId === namespaceId && a.normalizedAlias === normalizedAlias);
    },
    async insertAlias(input) {
      const clash = aliases.some(
        (a) => a.namespaceId === input.namespaceId && a.normalizedAlias === input.normalizedAlias,
      );
      if (clash) return undefined;
      nextAliasId += 1;
      const alias: EntityAlias = {
        id: nextAliasId,
        publicId: `als${nextAliasId}`,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        entityId: input.entityId,
        alias: input.alias,
        normalizedAlias: input.normalizedAlias,
        source: input.source,
        createdAt: new Date("2026-12-27T00:00:00Z"),
      };
      aliases.push(alias);
      return alias;
    },
    async deleteAlias(id) {
      const index = aliases.findIndex((a) => a.id === id);
      if (index === -1) return false;
      aliases.splice(index, 1);
      return true;
    },
    async lockByPublicId() {
      return undefined;
    },
    async countReferences() {
      return {
        relations: 0, facts: 0, events: 0, mergedInto: 0,
        resolutionCandidates: 0, merges: 0, splits: 0,
      };
    },
    async delete() {
      return false;
    },
  };
  const transactions: EntityTransactions = {
    run: (fn) =>
      fn({
        entities: repo,
        publish: async (event) => {
          published.push(event);
          return true;
        },
        publishRecord: async () => undefined,
        snapshots: fakeSnapshots(),
        deleteEvidenceLinks: async () => undefined,
      }),
  };
  const authority = fakeAuthority();
  const service = new EntityService(repo, ontology, authority, transactions);
  return { repo, entities, aliases, published, transactions, service, authority };
}

const writeInput = { orgId: 1, namespaceId: 2 };

describe("EntityService alias management", () => {
  it("adds, lists and deletes an alias with manual source by default", async () => {
    const { service, aliases, published, authority } = fakeStore([entityRow(1)]);
    const added = await service.addAlias({ ...writeInput, publicId: "ent1", alias: "  Ａlice " });
    expect(added.alias).toBe("Ａlice");
    expect(added.normalizedAlias).toBe(normalizeEntityName("Ａlice"));
    expect(added.source).toBe("manual");
    expect(added.entityId).toBe(1);

    const ctx = await fakeCtx(authority, 2);
    const listed = await service.listAliases(ctx, "ent1");
    expect(listed.map((a) => a.publicId)).toEqual([added.publicId]);

    await service.removeAlias({ ...writeInput, publicId: "ent1", aliasPublicId: added.publicId });
    expect(aliases).toHaveLength(0);
    expect(published.map((e) => e.event_type)).toEqual(["entity.updated", "entity.updated"]);
    expect(published[0]).toMatchObject({
      aggregate_type: "entity",
      aggregate_id: "1",
      payload: { entity_id: "1" },
    });
  });

  it("accepts extraction and merge sources", async () => {
    const { service } = fakeStore([entityRow(1)]);
    const extraction = await service.addAlias({ ...writeInput, publicId: "ent1", alias: "e", source: "extraction" });
    const merge = await service.addAlias({ ...writeInput, publicId: "ent1", alias: "m", source: "merge" });
    expect(extraction.source).toBe("extraction");
    expect(merge.source).toBe("merge");
  });

  it("returns 409 alias_conflict with the occupant public_id on a normalized clash", async () => {
    const { service, aliases, published } = fakeStore([entityRow(1), entityRow(2)]);
    await service.addAlias({ ...writeInput, publicId: "ent1", alias: "Ali" });
    const eventsBefore = published.length;
    await expect(
      service.addAlias({ ...writeInput, publicId: "ent2", alias: "  ali " }),
    ).rejects.toMatchObject({
      code: "alias_conflict",
      status: 409,
      details: { occupant_public_id: "ent1" },
    });
    expect(aliases).toHaveLength(1);
    expect(published).toHaveLength(eventsBefore);
  });

  it("re-adding the same normalized alias to the same entity is a no-op", async () => {
    const { service, aliases, published } = fakeStore([entityRow(1)]);
    const first = await service.addAlias({ ...writeInput, publicId: "ent1", alias: "Ali" });
    const again = await service.addAlias({ ...writeInput, publicId: "ent1", alias: " ali " });
    expect(again.publicId).toBe(first.publicId);
    expect(aliases).toHaveLength(1);
    expect(published).toHaveLength(1);
  });

  it("rejects an alias that normalizes to empty", async () => {
    const { service } = fakeStore([entityRow(1)]);
    await expect(
      service.addAlias({ ...writeInput, publicId: "ent1", alias: "   " }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("resolves a merged public id to the canonical entity for list/add/delete", async () => {
    const merged = entityRow(1, { mergedInto: 2, mergedIntoPublicId: "ent2", status: "merged" });
    const { service, aliases, authority } = fakeStore([merged, entityRow(2)]);
    const added = await service.addAlias({ ...writeInput, publicId: "ent1", alias: "Via Merged" });
    expect(added.entityId).toBe(2);

    const ctx = await fakeCtx(authority, 2);
    const listed = await service.listAliases(ctx, "ent1");
    expect(listed.map((a) => a.publicId)).toEqual([added.publicId]);

    await service.removeAlias({ ...writeInput, publicId: "ent1", aliasPublicId: added.publicId });
    expect(aliases).toHaveLength(0);
  });

  it("refuses to delete an alias attached to another entity", async () => {
    const { service } = fakeStore([entityRow(1), entityRow(2)]);
    const other = await service.addAlias({ ...writeInput, publicId: "ent2", alias: "Other" });
    await expect(
      service.removeAlias({ ...writeInput, publicId: "ent1", aliasPublicId: other.publicId }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("fails closed across namespaces and orgs", async () => {
    const { service } = fakeStore([entityRow(1)]);
    await expect(
      service.addAlias({ orgId: 1, namespaceId: 99, publicId: "ent1", alias: "x" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(
      service.addAlias({ orgId: 7, namespaceId: 2, publicId: "ent1", alias: "x" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(
      service.removeAlias({ ...writeInput, publicId: "ghost", aliasPublicId: "als1" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("create carries aliases[] and publishes one entity.created", async () => {
    const { service, aliases, published } = fakeStore();
    const created = await service.create({
      orgId: 1,
      namespaceId: 2,
      class: "Person",
      name: "Alice",
      createdBy: 9,
      aliases: ["Ali", "Ａlice"],
    });
    expect(aliases.map((a) => a.entityId)).toEqual([created.id, created.id]);
    expect(aliases.map((a) => a.normalizedAlias)).toEqual(["ali", "alice"]);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ event_type: "entity.created", aggregate_id: String(created.id) });
  });

  it("create with a conflicting alias fails without keeping the entity", async () => {
    const { service, entities } = fakeStore([entityRow(1)]);
    await service.addAlias({ ...writeInput, publicId: "ent1", alias: "Taken" });
    const before = entities.length;
    await expect(
      service.create({
        orgId: 1,
        namespaceId: 2,
        class: "Person",
        name: "New Person",
        createdBy: 9,
        aliases: ["taken"],
      }),
    ).rejects.toMatchObject({ code: "alias_conflict", status: 409 });
    // The fake transaction does not roll back; the DB suite pins atomicity.
    expect(entities.length).toBeGreaterThanOrEqual(before);
  });

  it("update replaces the alias set, keeping survivors' public ids", async () => {
    const { service, aliases, published } = fakeStore([entityRow(1)]);
    const keep = await service.addAlias({ ...writeInput, publicId: "ent1", alias: "Keep" });
    await service.addAlias({ ...writeInput, publicId: "ent1", alias: "Drop" });
    const eventsBefore = published.length;

    const updated = await service.update({ ...writeInput, publicId: "ent1", aliases: ["Keep", "New"] });
    expect(updated.version).toBe(2);
    expect(aliases.map((a) => a.alias).sort()).toEqual(["Keep", "New"]);
    expect(aliases.find((a) => a.alias === "Keep")!.publicId).toBe(keep.publicId);
    expect(published).toHaveLength(eventsBefore + 1);
    expect(published[published.length - 1]).toMatchObject({ aggregate_version: 2 });
  });

  it("update with an unchanged alias set still publishes entity.updated", async () => {
    const { service, published } = fakeStore([entityRow(1)]);
    await service.addAlias({ ...writeInput, publicId: "ent1", alias: "Keep" });
    const eventsBefore = published.length;
    await service.update({ ...writeInput, publicId: "ent1", aliases: [" keep "] });
    // The entity row itself was rewritten (version bump), so readers must refresh.
    expect(published).toHaveLength(eventsBefore + 1);
    expect(published[published.length - 1]).toMatchObject({ event_type: "entity.updated" });
  });

  it("update onto another entity's alias fails with alias_conflict", async () => {
    const { service } = fakeStore([entityRow(1), entityRow(2)]);
    await service.addAlias({ ...writeInput, publicId: "ent2", alias: "Taken" });
    await expect(
      service.update({ ...writeInput, publicId: "ent1", name: "Renamed", aliases: ["taken"] }),
    ).rejects.toMatchObject({
      code: "alias_conflict",
      status: 409,
      details: { occupant_public_id: "ent2" },
    });
  });
});

describe("alias review regressions", () => {
  it("update via a merged public id edits the canonical, never the merged row", async () => {
    const merged = entityRow(1, { mergedInto: 2, mergedIntoPublicId: "ent2", status: "merged" });
    const { service, entities, aliases, published } = fakeStore([merged, entityRow(2)]);
    const updated = await service.update({ ...writeInput, publicId: "ent1", name: "Renamed", aliases: ["X"] });
    expect(updated.id).toBe(2);
    expect(updated.canonicalName).toBe("Renamed");
    expect(aliases.map((a) => a.entityId)).toEqual([2]);
    expect(entities.find((e) => e.id === 1)!.version).toBe(1);
    expect(entities.find((e) => e.id === 1)!.canonicalName).toBe("Entity 1");
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ aggregate_id: "2" });
  });

  it("name-only update via a merged public id also hits the canonical", async () => {
    const merged = entityRow(1, { mergedInto: 2, mergedIntoPublicId: "ent2", status: "merged" });
    const { service, entities } = fakeStore([merged, entityRow(2)]);
    const updated = await service.update({ ...writeInput, publicId: "ent1", name: "Renamed" });
    expect(updated.id).toBe(2);
    expect(entities.find((e) => e.id === 1)!.version).toBe(1);
  });

  /** First insert of "x" conflicts, then the occupant vanishes before lookup. */
  function vanishedOccupant(store: ReturnType<typeof fakeStore>, always = false) {
    const insert = store.repo.insertAlias.bind(store.repo);
    const find = store.repo.findAliasByNormalized.bind(store.repo);
    let attempts = 0;
    store.repo.insertAlias = async (input) => {
      if (input.normalizedAlias === "x" && ((attempts += 1) === 1 || always)) return undefined;
      return insert(input);
    };
    store.repo.findAliasByNormalized = async (ns, normalized) =>
      normalized === "x" ? undefined : find(ns, normalized);
  }

  it("single add retries once when the occupant vanishes mid-conflict", async () => {
    const store = fakeStore([entityRow(1)]);
    vanishedOccupant(store);
    const added = await store.service.addAlias({ ...writeInput, publicId: "ent1", alias: "X" });
    expect(added.normalizedAlias).toBe("x");
    expect(store.aliases).toHaveLength(1);
    expect(store.published).toHaveLength(1);
  });

  it("batch add retries once when the occupant vanishes mid-conflict", async () => {
    const store = fakeStore();
    vanishedOccupant(store);
    const created = await store.service.create({
      orgId: 1, namespaceId: 2, class: "Person", name: "Alice", createdBy: 9, aliases: ["X"],
    });
    expect(store.aliases.map((a) => a.entityId)).toEqual([created.id]);
    expect(store.published).toHaveLength(1);
  });

  it("fails loudly instead of silently dropping an unresolvable conflict", async () => {
    const store = fakeStore([entityRow(1)]);
    vanishedOccupant(store, true);
    await expect(
      store.service.addAlias({ ...writeInput, publicId: "ent1", alias: "X" }),
    ).rejects.toMatchObject({ status: 500 });
    await expect(
      store.service.create({ orgId: 1, namespaceId: 2, class: "Person", name: "Bob", createdBy: 9, aliases: ["X"] }),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("removeAlias publishes nothing when the row was already deleted", async () => {
    const store = fakeStore([entityRow(1)]);
    const added = await store.service.addAlias({ ...writeInput, publicId: "ent1", alias: "X" });
    const eventsBefore = store.published.length;
    store.repo.deleteAlias = async () => false;
    await store.service.removeAlias({ ...writeInput, publicId: "ent1", aliasPublicId: added.publicId });
    expect(store.published).toHaveLength(eventsBefore);
  });
});

// ---------------------------------------------------------------------------
// route tests (fake service)
// ---------------------------------------------------------------------------

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const unauthenticated: Authenticator = {
  authenticate: async () => {
    throw new AppError("unauthenticated", 401, "unauthenticated");
  },
  principalOf: () => caller,
};
const allowed: Authorizer = { require: async () => undefined };
const denied: Authorizer = {
  require: async () => {
    throw new AppError("forbidden", 403, "denied");
  },
};
const namespaceDirectory: NamespaceDirectory = { resolve: async (_orgId, ids) => ids.map(() => 2) };
const disabledGate: NamespacePluginGate = {
  isEnabled: async () => false,
  isAnyEnabled: async () => false,
  requireEnabled: async (_ns, key) => {
    throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
  },
};

const aliasRow: EntityAlias = {
  id: 501,
  publicId: "als1",
  orgId: 1,
  namespaceId: 2,
  entityId: 1,
  alias: "Ali",
  normalizedAlias: "ali",
  source: "manual",
  createdAt: new Date("2026-12-27T00:00:00Z"),
};

function aliasServer(options: {
  auth?: Authenticator;
  authorizer?: Authorizer;
  gate?: NamespacePluginGate;
  missing?: boolean;
} = {}) {
  const calls = {
    add: [] as AddAliasInput[],
    remove: [] as Array<{ orgId: number; namespaceId: number; publicId: string; aliasPublicId: string }>,
    list: [] as string[],
    create: [] as Array<Record<string, unknown>>,
    update: [] as Array<Record<string, unknown>>,
    actions: [] as string[],
    gateKeys: [] as string[],
  };
  const gate: NamespacePluginGate = options.gate ?? {
    isEnabled: async () => true,
    isAnyEnabled: async () => true,
    requireEnabled: async (_ns, key) => {
      calls.gateKeys.push(key);
    },
  };
  const authorizer: Authorizer = {
    require: async (input) => {
      calls.actions.push(input.action);
      return (options.authorizer ?? allowed).require(input);
    },
  };
  const entities = {
    async get(orgId: number, publicId: string) {
      if (options.missing === true || orgId !== 1 || publicId !== "ent1") {
        throw new AppError("not_found", 404, "entity not found");
      }
      return entityRow(1);
    },
    async listAliases(_ctx: unknown, publicId: string) {
      calls.list.push(publicId);
      return [aliasRow];
    },
    async addAlias(input: AddAliasInput) {
      calls.add.push(input);
      return aliasRow;
    },
    async removeAlias(input: { orgId: number; namespaceId: number; publicId: string; aliasPublicId: string }) {
      calls.remove.push(input);
    },
    async create(input: Record<string, unknown>) {
      calls.create.push(input);
      return entityRow(1);
    },
    async update(input: Record<string, unknown>) {
      calls.update.push(input);
      return entityRow(1);
    },
  } as unknown as EntityService;
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerEntityRoutes(app, {
    entities,
    authenticator: options.auth ?? authenticator,
    authorizer,
    authority: fakeAuthority(),
    namespaceDirectory,
    gate,
  });
  return { app, calls, entities };
}

describe("entity alias routes", () => {
  it("POST authorizes write on the entity's namespace, checks the gate, returns public shape", async () => {
    const { app, calls } = aliasServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/entities/ent1/aliases",
      payload: { alias: "Ali", source: "extraction" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      public_id: "als1",
      alias: "Ali",
      source: "manual",
      created_at: "2026-12-27T00:00:00.000Z",
    });
    expect(calls.actions).toEqual(["write"]);
    expect(calls.gateKeys).toEqual(["semantic.graph"]);
    expect(calls.add).toEqual([
      { orgId: 1, namespaceId: 2, publicId: "ent1", alias: "Ali", source: "extraction", updatedBy: 9, actorType: "user" },
    ]);
    await app.close();
  });

  it("POST omits source when absent so the service defaults to manual", async () => {
    const { app, calls } = aliasServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/entities/ent1/aliases",
      payload: { alias: "Ali" },
    });
    expect(response.statusCode).toBe(200);
    expect(calls.add).toEqual([{ orgId: 1, namespaceId: 2, publicId: "ent1", alias: "Ali", updatedBy: 9, actorType: "user" }]);
    await app.close();
  });

  it("POST rejects unknown fields, invalid source and empty alias", async () => {
    const { app, calls } = aliasServer();
    for (const payload of [
      { alias: "Ali", extra: true },
      { alias: "Ali", source: "import" },
      { alias: "" },
      {},
    ]) {
      const response = await app.inject({ method: "POST", url: "/v3/entities/ent1/aliases", payload });
      expect(response.statusCode).toBe(400);
    }
    expect(calls.add).toEqual([]);
    await app.close();
  });

  it("GET lists aliases through the read context", async () => {
    const { app, calls } = aliasServer();
    const response = await app.inject({ method: "GET", url: "/v3/entities/ent1/aliases" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ public_id: "als1", alias: "Ali", source: "manual", created_at: "2026-12-27T00:00:00.000Z" }],
    });
    expect(calls.list).toEqual(["ent1"]);
    await app.close();
  });

  it("DELETE authorizes write, checks the gate and returns 204", async () => {
    const { app, calls } = aliasServer();
    const response = await app.inject({ method: "DELETE", url: "/v3/entities/ent1/aliases/als1" });
    expect(response.statusCode).toBe(204);
    expect(calls.actions).toEqual(["write"]);
    expect(calls.gateKeys).toEqual(["semantic.graph"]);
    expect(calls.remove).toEqual([
      { orgId: 1, namespaceId: 2, publicId: "ent1", aliasPublicId: "als1", updatedBy: 9, actorType: "user" },
    ]);
    await app.close();
  });

  it("requires authentication on every alias route", async () => {
    const { app, calls } = aliasServer({ auth: unauthenticated });
    for (const [method, url] of [
      ["GET", "/v3/entities/ent1/aliases"],
      ["POST", "/v3/entities/ent1/aliases"],
      ["DELETE", "/v3/entities/ent1/aliases/als1"],
    ] as const) {
      const response = await app.inject({ method, url, payload: { alias: "Ali" } });
      expect(response.statusCode).toBe(401);
    }
    expect(calls.add).toEqual([]);
    expect(calls.remove).toEqual([]);
    expect(calls.list).toEqual([]);
    await app.close();
  });

  it("POST/DELETE require namespace write permission before any write", async () => {
    const { app, calls } = aliasServer({ authorizer: denied });
    const post = await app.inject({ method: "POST", url: "/v3/entities/ent1/aliases", payload: { alias: "Ali" } });
    expect(post.statusCode).toBe(403);
    const del = await app.inject({ method: "DELETE", url: "/v3/entities/ent1/aliases/als1" });
    expect(del.statusCode).toBe(403);
    expect(calls.add).toEqual([]);
    expect(calls.remove).toEqual([]);
    await app.close();
  });

  it("GET requires namespace read permission", async () => {
    const { app } = aliasServer();
    // Re-register with an authority whose issue() denies read.
    await app.close();
    const denying = aliasServerWithReadDenial();
    const response = await denying.inject({ method: "GET", url: "/v3/entities/ent1/aliases" });
    expect(response.statusCode).toBe(403);
    await denying.close();
  });

  it("blocks writes when the semantic.graph plugin is disabled", async () => {
    const { app, calls } = aliasServer({ gate: disabledGate });
    const post = await app.inject({ method: "POST", url: "/v3/entities/ent1/aliases", payload: { alias: "Ali" } });
    expect(post.statusCode).toBe(409);
    expect(post.json().code).toBe("plugin_disabled");
    const del = await app.inject({ method: "DELETE", url: "/v3/entities/ent1/aliases/als1" });
    expect(del.statusCode).toBe(409);
    expect(calls.add).toEqual([]);
    expect(calls.remove).toEqual([]);
    await app.close();
  });

  it("unknown or cross-org entities fail closed with 404", async () => {
    const { app, calls } = aliasServer({ missing: true });
    const get = await app.inject({ method: "GET", url: "/v3/entities/ent1/aliases" });
    expect(get.statusCode).toBe(404);
    const post = await app.inject({ method: "POST", url: "/v3/entities/ent1/aliases", payload: { alias: "Ali" } });
    expect(post.statusCode).toBe(404);
    const del = await app.inject({ method: "DELETE", url: "/v3/entities/ent1/aliases/als1" });
    expect(del.statusCode).toBe(404);
    expect(calls.add).toEqual([]);
    expect(calls.remove).toEqual([]);
    await app.close();
  });

  it("POST /v3/entities forwards aliases[] to create", async () => {
    const { app, calls } = aliasServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "sp-public", class: "Person", name: "Alice", aliases: ["Ali"] },
    });
    expect(response.statusCode).toBe(200);
    expect(calls.create).toEqual([
      { orgId: 1, namespaceId: 2, class: "Person", name: "Alice", createdBy: 9, aliases: ["Ali"] },
    ]);
    await app.close();
  });

  it("POST /v3/entities rejects a non-string aliases array", async () => {
    const { app, calls } = aliasServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "sp-public", class: "Person", name: "Alice", aliases: [3] },
    });
    expect(response.statusCode).toBe(400);
    expect(calls.create).toEqual([]);
    await app.close();
  });
});

function aliasServerWithReadDenial() {
  const entities = {
    async get() {
      return entityRow(1);
    },
    async listAliases() {
      return [aliasRow];
    },
  } as unknown as EntityService;
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerEntityRoutes(app, {
    entities,
    authenticator,
    authorizer: allowed,
    authority: testAuthority({
      require: async () => {
        throw new AppError("permission_denied", 403, "no read");
      },
    }),
    namespaceDirectory,
  });
  return app;
}

const graphRow: KnowledgeGraph = {
  id: 1,
  publicId: "g1",
  orgId: 1,
  namespaceId: 2,
  namespacePublicId: "sp-public",
  ontologyId: 3,
  ontologyPublicId: "o1",
  ontologyVersion: 1,
  name: "g1",
  description: "",
  status: "active",
  preventSelfReview: false,
  requireReviewerRole: "manager",
  createdBy: 9,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

function nodePatchServer() {
  const updates: Array<Record<string, unknown>> = [];
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerGraphRoutes(app, {
    graphs: {
      async get(orgId: number, publicId: string) {
        if (orgId !== 1 || publicId !== "g1") throw new AppError("not_found", 404, "graph not found");
        return graphRow;
      },
    } as unknown as GraphService,
    ontology: {} as GraphOntologyService,
    entities: {
      async update(input: Record<string, unknown>) {
        updates.push(input);
        return entityRow(1);
      },
    } as unknown as EntityService,
    relations: {} as RelationService,
    imports: {} as GraphImportService,
    authenticator,
    authorizer: allowed,
    namespaceDirectory,
    readableNamespaces: { readNamespaceIds: async () => [2] },
  });
  return { app, updates };
}

describe("node PATCH aliases", () => {
  it("forwards aliases[] to EntityService.update", async () => {
    const { app, updates } = nodePatchServer();
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent1",
      payload: { name: "Alice", aliases: ["Ali", "Alicia"] },
    });
    expect(response.statusCode).toBe(200);
    expect(updates).toEqual([
      { orgId: 1, namespaceId: 2, publicId: "ent1", name: "Alice", aliases: ["Ali", "Alicia"], updatedBy: 9, actorType: "user" },
    ]);
    await app.close();
  });

  it("keeps name/properties-only patches unchanged and rejects bad aliases", async () => {
    const { app, updates } = nodePatchServer();
    const plain = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent1",
      payload: { name: "Alice" },
    });
    expect(plain.statusCode).toBe(200);
    expect(updates[0]).toEqual({ orgId: 1, namespaceId: 2, publicId: "ent1", name: "Alice", updatedBy: 9, actorType: "user" });
    const bad = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent1",
      payload: { aliases: [""] },
    });
    expect(bad.statusCode).toBe(400);
    expect(updates).toHaveLength(1);
    await app.close();
  });
});

// ---------------------------------------------------------------------------
// real PostgreSQL behavior
// ---------------------------------------------------------------------------

function dbServices(db: Db, authority: GraphReadContextAuthority = dbAuthority(db)) {
  const ontologyService = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entities = new EntityService(
    new PostgresEntityRepository(db),
    ontologyService,
    authority,
    new PostgresEntityTransactions(db),
  );
  const operations = new EntityOperationService(
    new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter()),
    ontologyService,
  );
  return { entities, operations };
}

async function person(db: Db, f: BoundGraphFixture, name: string): Promise<Entity> {
  const { entities } = dbServices(db);
  return entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Person",
    name,
    properties: { name },
    createdBy: f.userId,
    status: "published",
  });
}

async function updatedEvents(db: Db, f: BoundGraphFixture, entityId: number) {
  const rows = await sql<{ aggregate_version: string; payload: Record<string, unknown> }>`
    select aggregate_version, payload from outbox_events
    where namespace_id = ${f.namespaceId}
      and event_type = 'entity.updated'
      and aggregate_id = ${String(entityId)}
    order by id
  `.execute(db);
  return rows.rows;
}

describeDb("entity aliases (real PG)", () => {
  const getDb = useTestDb();

  it("add/list/delete round-trip writes entity.updated in the same transaction", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities } = dbServices(db, authority);
    const alice = await person(db, f, "Alice");

    const added = await entities.addAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "  Ａli ",
    });
    expect(added.source).toBe("manual");
    expect(added.normalizedAlias).toBe("ali");

    const listed = await entities.listAliases(ctx, alice.publicId);
    expect(listed.map((a) => a.publicId)).toEqual([added.publicId]);

    const events = await updatedEvents(db, f, alice.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ entity_id: String(alice.id) });

    await entities.removeAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, aliasPublicId: added.publicId,
    });
    expect(await entities.listAliases(ctx, alice.publicId)).toEqual([]);
    expect(await updatedEvents(db, f, alice.id)).toHaveLength(2);
  });

  it("normalized conflict returns 409 with the occupant public_id and writes nothing", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = dbServices(db);
    const alice = await person(db, f, "Alice");
    const bob = await person(db, f, "Bob");
    await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "Ali" });
    const before = await updatedEvents(db, f, bob.id);

    await expect(
      entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: bob.publicId, alias: " ali " }),
    ).rejects.toMatchObject({
      code: "alias_conflict",
      status: 409,
      details: { occupant_public_id: alice.publicId },
    });
    expect(await updatedEvents(db, f, bob.id)).toEqual(before);
    const rows = await sql<{ count: number }>`
      select count(*)::int as count from entity_aliases where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(rows.rows[0]!.count).toBe(1);
  });

  it("re-adding the same alias is idempotent and emits no extra event", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = dbServices(db);
    const alice = await person(db, f, "Alice");
    const first = await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "Ali" });
    const again = await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "ALI" });
    expect(again.publicId).toBe(first.publicId);
    expect(await updatedEvents(db, f, alice.id)).toHaveLength(1);
  });

  it("the same normalized alias may live in another namespace", async () => {
    const db = getDb();
    const f1 = await createBoundGraph(db);
    const f2 = await createBoundGraph(db, { orgId: f1.orgId });
    const { entities } = dbServices(db);
    const a = await person(db, f1, "Alice");
    const b = await person(db, f2, "Bob");
    await entities.addAlias({ orgId: f1.orgId, namespaceId: f1.namespaceId, publicId: a.publicId, alias: "Shared" });
    const second = await entities.addAlias({ orgId: f2.orgId, namespaceId: f2.namespaceId, publicId: b.publicId, alias: "shared" });
    expect(second.namespaceId).toBe(f2.namespaceId);
  });

  it("merged entity public ids resolve to the canonical for list/add/delete", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities, operations } = dbServices(db, authority);
    const alice = await person(db, f, "Alice");
    const alicia = await person(db, f, "Alicia");
    const migrated = await seedAlias(db, f, alicia, "Ali");
    await operations.merge({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      canonicalPublicId: alice.publicId,
      mergedPublicId: alicia.publicId,
      actorId: f.userId,
      reason: "same person",
      idempotencyKey: "alias-merge",
    });

    const listed = await entities.listAliases(ctx, alicia.publicId);
    const normalized = listed.map((a) => a.normalizedAlias).sort();
    expect(normalized).toEqual(["ali", "alicia"]);
    expect(listed.every((a) => a.entityId === alice.id)).toBe(true);

    const added = await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alicia.publicId, alias: "Via Merged" });
    expect(added.entityId).toBe(alice.id);
    await entities.removeAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alicia.publicId, aliasPublicId: added.publicId });

    // An alias still attached to another entity is never deletable through this one.
    const bob = await person(db, f, "Bob");
    const bobAlias = await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: bob.publicId, alias: "Bobby" });
    await expect(
      entities.removeAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, aliasPublicId: bobAlias.publicId }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(migrated.publicId).toBeTruthy();
  });

  it("create with aliases[] is atomic: a conflict rolls back the entity and the event", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = dbServices(db);
    const alice = await person(db, f, "Alice");
    await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "Taken" });

    await expect(
      entities.create({
        orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "New Person",
        properties: { name: "New Person" }, createdBy: f.userId, status: "published", aliases: ["Fresh", "taken"],
      }),
    ).rejects.toMatchObject({ code: "alias_conflict", status: 409 });

    const rows = await sql<{ count: number }>`
      select count(*)::int as count from entities
      where namespace_id = ${f.namespaceId} and normalized_name = 'new person'
    `.execute(db);
    expect(rows.rows[0]!.count).toBe(0);
    const aliasRows = await sql<{ count: number }>`
      select count(*)::int as count from entity_aliases
      where namespace_id = ${f.namespaceId} and normalized_alias = 'fresh'
    `.execute(db);
    expect(aliasRows.rows[0]!.count).toBe(0);
  });

  it("create with aliases[] stores them and publishes one entity.created", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities } = dbServices(db, authority);
    const created = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: f.userId, status: "published", aliases: ["Ali", "Ａlice"],
    });
    const listed = await entities.listAliases(ctx, created.publicId);
    expect(listed.map((a) => a.normalizedAlias).sort()).toEqual(["ali", "alice"]);
    const rows = await sql<{ count: number }>`
      select count(*)::int as count from outbox_events
      where namespace_id = ${f.namespaceId} and event_type = 'entity.created'
        and aggregate_id = ${String(created.id)}
    `.execute(db);
    expect(rows.rows[0]!.count).toBe(1);
    expect(await updatedEvents(db, f, created.id)).toHaveLength(0);
  });

  it("update replaces aliases atomically and bumps the version", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities } = dbServices(db, authority);
    const alice = await person(db, f, "Alice");
    const keep = await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "Keep" });
    await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "Drop" });

    const updated = await entities.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, aliases: ["Keep", "New"],
    });
    expect(updated.version).toBe(alice.version + 1);
    const listed = await entities.listAliases(ctx, alice.publicId);
    expect(listed.map((a) => a.alias).sort()).toEqual(["Keep", "New"]);
    expect(listed.find((a) => a.alias === "Keep")!.publicId).toBe(keep.publicId);
    const events = await updatedEvents(db, f, alice.id);
    expect(Number(events[events.length - 1]!.aggregate_version)).toBe(updated.version);
  });

  it("update with a conflicting alias rolls back the rename too", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = dbServices(db);
    const alice = await person(db, f, "Alice");
    const bob = await person(db, f, "Bob");
    await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: bob.publicId, alias: "Taken" });

    await expect(
      entities.update({
        orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, name: "Renamed", aliases: ["taken"],
      }),
    ).rejects.toMatchObject({ code: "alias_conflict", status: 409 });

    const row = await sql<{ canonical_name: string; version: number }>`
      select canonical_name, version from entities where id = ${alice.id}
    `.execute(db);
    expect(row.rows[0]!.canonical_name).toBe("Alice");
    expect(row.rows[0]!.version).toBe(alice.version);
  });

  it("listAliases fails closed on forged contexts and restricted entities", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities } = dbServices(db, authority);
    const visible = await person(db, f, "Visible");
    const restricted = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Restricted",
      properties: { name: "Restricted" }, createdBy: f.userId, status: "published", visibility: "restricted",
    });
    await entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: restricted.publicId, alias: "Hidden" });

    await expect(entities.listAliases(ctx, restricted.publicId)).rejects.toMatchObject({ status: 404 });
    expect((await entities.listAliases(ctx, visible.publicId)).length).toBe(0);

    const forged = await fakeCtx(fakeAuthority(), f.namespaceId, f.orgId);
    await expect(entities.listAliases(forged, visible.publicId)).rejects.toMatchObject({ status: 403 });
  });

  it("cross-namespace and cross-org writes fail closed with 404", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const other = await createNamespaceInOrg(db, f.orgId);
    const { entities } = dbServices(db);
    const alice = await person(db, f, "Alice");
    await expect(
      entities.addAlias({ orgId: f.orgId, namespaceId: other.namespaceId, publicId: alice.publicId, alias: "x" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(
      entities.addAlias({ orgId: f.orgId + 1000, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "x" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("update via a merged public id never attaches aliases to the merged row", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities, operations } = dbServices(db, authority);
    const alice = await person(db, f, "Alice");
    const alicia = await person(db, f, "Alicia");
    await operations.merge({
      orgId: f.orgId, namespaceId: f.namespaceId,
      canonicalPublicId: alice.publicId, mergedPublicId: alicia.publicId,
      actorId: f.userId, reason: "same person", idempotencyKey: "alias-patch-merge",
    });
    const mergedRow = () => sql<{ canonical_name: string; version: number }>`
      select canonical_name, version from entities where id = ${alicia.id}
    `.execute(db);
    const before = (await mergedRow()).rows[0]!;

    const updated = await entities.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alicia.publicId,
      name: "Alice Renamed", aliases: ["Via Patch"],
    });
    expect(updated.publicId).toBe(alice.publicId);
    expect(updated.canonicalName).toBe("Alice Renamed");
    expect((await mergedRow()).rows[0]!).toEqual(before);
    const stray = await sql<{ count: number }>`
      select count(*)::int as count from entity_aliases where entity_id = ${alicia.id}
    `.execute(db);
    expect(stray.rows[0]!.count).toBe(0);
    const listed = await entities.listAliases(ctx, alice.publicId);
    expect(listed.map((a) => a.normalizedAlias)).toEqual(["via patch"]);
    expect(listed.every((a) => a.entityId === alice.id)).toBe(true);
    const events = await updatedEvents(db, f, alice.id);
    expect(Number(events[events.length - 1]!.aggregate_version)).toBe(updated.version);

    // Name-only updates resolve the merged id the same way.
    const renamed = await entities.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alicia.publicId, name: "Alice Again",
    });
    expect(renamed.publicId).toBe(alice.publicId);
    expect(renamed.canonicalName).toBe("Alice Again");
    expect((await mergedRow()).rows[0]!).toEqual(before);
  });
});
