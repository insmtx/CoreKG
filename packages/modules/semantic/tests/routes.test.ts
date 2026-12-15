import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { EntityRepository, FactRepository, OntologyPort } from "../src/application/ports.js";
import { EntityService } from "../src/application/entity-service.js";
import { FactService } from "../src/application/fact-service.js";
import type { Entity } from "../src/domain/entity.js";
import { registerEntityRoutes } from "../src/interfaces/entity.routes.js";
import { registerFactRoutes } from "../src/interfaces/fact.routes.js";
import type { Authenticator, Authorizer, NamespaceDirectory } from "../src/interfaces/http.js";

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const namespaceDirectory: NamespaceDirectory = { resolve: async (_orgId, ids) => ids.map(() => 2) };
const allowed: Authorizer = { require: async () => undefined };
const denied: Authorizer = {
  require: async () => {
    throw new AppError("forbidden", 403, "denied");
  },
};

const ontology: OntologyPort = {
  resolveClass: async (_orgId, name) => (name === "Person" ? 10 : undefined),
  resolveRelationType: async () => undefined,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
};

function entityRepository(): EntityRepository {
  const entities: Entity[] = [];
  return {
    async findByNaturalKey({ namespaceId, classId, normalizedName }) {
      return entities.find(
        (entity) =>
          entity.namespaceId === namespaceId &&
          entity.classId === classId &&
          entity.normalizedName === normalizedName,
      );
    },
    async findById(id) {
      return entities.find((entity) => entity.id === id);
    },
    async findByPublicId(_orgId, publicId) {
      return entities.find((entity) => entity.publicId === publicId);
    },
    async insert(input) {
      const entity: Entity = {
        id: entities.length + 1,
        publicId: "ent-created",
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        classId: input.classId,
        className: "Person",
        canonicalName: input.canonicalName,
        normalizedName: input.normalizedName,
        properties: input.properties,
        visibility: input.visibility,
        mergedInto: null,
        mergedIntoPublicId: null,
        version: 1,
        status: input.status,
        confidence: input.confidence,
      };
      entities.push(entity);
      return entity;
    },
    async update(input) {
      const index = entities.findIndex((entity) => entity.id === input.id);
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
    async list() {
      return { items: entities, nextCursor: null };
    },
  };
}

function factRepository(): FactRepository {
  const facts: Parameters<FactRepository["insert"]>[0][] = [];
  return {
    async insert(input) {
      facts.push(input);
      return {
        id: facts.length,
        publicId: "fct-created",
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subjectId: input.subjectId,
        subjectPublicId: "ent-created",
        predicate: input.predicate,
        value: input.value,
        validFrom: input.validFrom,
        validTo: input.validTo,
        recordedAt: input.recordedAt,
        visibility: input.visibility,
        status: input.status,
      };
    },
    async list() {
      return { items: [], nextCursor: null };
    },
    async listConflicts() {
      return [];
    },
  };
}

function server() {
  return createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
}

describe("semantic routes", () => {
  it("creates an entity without leaking internal ids", async () => {
    const app = server();
    const repo = entityRepository();
    const entities = new EntityService(repo, ontology);
    registerEntityRoutes(app, { entities, authenticator, authorizer: allowed, namespaceDirectory });

    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "sp-public", class: "Person", name: "Alice" },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ public_id: "ent-created", class: "Person", name: "Alice" });
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("org_id");
    await app.close();
  });

  it("rejects an unknown field instead of ignoring it", async () => {
    const app = server();
    registerEntityRoutes(app, {
      entities: new EntityService(entityRepository(), ontology),
      authenticator,
      authorizer: allowed,
      namespaceDirectory,
    });

    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "sp-public", class: "Person", name: "Alice", clas: "typo" },
    });

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("requires namespace_id when listing", async () => {
    const app = server();
    registerEntityRoutes(app, {
      entities: new EntityService(entityRepository(), ontology),
      authenticator,
      authorizer: allowed,
      namespaceDirectory,
    });

    const response = await app.inject({ method: "GET", url: "/v3/entities" });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("parses a typed fact value and returns its public subject", async () => {
    const app = server();
    const repo = entityRepository();
    const entities = new EntityService(repo, ontology);
    registerFactRoutes(app, {
      facts: new FactService(factRepository(), repo),
      entities,
      authenticator,
      authorizer: allowed,
      namespaceDirectory,
    });

    await entities.create({ orgId: 1, namespaceId: 2, class: "Person", name: "Alice", createdBy: 9 });

    const response = await app.inject({
      method: "POST",
      url: "/v3/facts",
      payload: {
        namespace_id: "sp-public",
        subject_id: "ent-created",
        predicate: "age",
        value: { type: "number", value: 42 },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      public_id: "fct-created",
      subject: "ent-created",
      value: { type: "number", value: 42 },
    });
    expect(response.json()).not.toHaveProperty("id");
    await app.close();
  });

  it("still accepts the deprecated namespace_id field", async () => {
    const app = server();
    registerEntityRoutes(app, {
      entities: new EntityService(entityRepository(), ontology),
      authenticator,
      authorizer: allowed,
      namespaceDirectory,
    });

    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "sp-public", class: "Person", name: "Alice" },
    });

    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it("denies direct graph routes without namespace access", async () => {
    const app = server();
    registerEntityRoutes(app, {
      entities: new EntityService(entityRepository(), ontology),
      authenticator,
      authorizer: denied,
      namespaceDirectory,
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "sp-public", class: "Person", name: "Alice" },
    });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it("lists fact conflicts before the facts collection route", async () => {
    const app = server();
    const repo = entityRepository();
    const entities = new EntityService(repo, ontology);
    const fact = {
      id: 1,
      publicId: "fct1",
      orgId: 1,
      namespaceId: 2,
      subjectId: 1,
      subjectPublicId: "ent-created",
      predicate: "age",
      value: { type: "number" as const, value: 42 },
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: null,
      recordedAt: new Date("2026-01-01T00:00:00Z"),
      visibility: "space" as const,
      status: "published" as const,
    };
    const other = { ...fact, id: 2, publicId: "fct2", value: { type: "number" as const, value: 43 } };
    const factsRepo: FactRepository = {
      ...factRepository(),
      async listConflicts() {
        return [{
          existing: fact,
          conflicting: other,
          overlapFrom: new Date("2026-01-01T00:00:00Z"),
          overlapTo: null,
        }];
      },
    };
    registerFactRoutes(app, {
      facts: new FactService(factsRepo, repo),
      entities,
      authenticator,
      authorizer: allowed,
      namespaceDirectory,
    });

    const response = await app.inject({
      method: "GET",
      url: "/v3/facts/conflicts?namespace_id=sp-public",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({
      subject: "ent-created",
      predicate: "age",
      existing: { public_id: "fct1" },
      conflicting: { public_id: "fct2" },
    });
    await app.close();
  });
});
