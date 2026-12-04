import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import type { AuthenticatedCaller } from "@corekg/shared";
import type { EntityRepository, FactRepository, OntologyPort } from "../src/application/ports.js";
import { EntityService } from "../src/application/entity-service.js";
import { FactService } from "../src/application/fact-service.js";
import type { Entity } from "../src/domain/entity.js";
import { registerEntityRoutes } from "../src/interfaces/entity.routes.js";
import { registerFactRoutes } from "../src/interfaces/fact.routes.js";
import type { Authenticator, SpaceDirectory } from "../src/interfaces/http.js";

const caller: AuthenticatedCaller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0 };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const spaces: SpaceDirectory = { resolve: async (_orgId, ids) => ids.map(() => 2) };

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
    async findByNaturalKey({ spaceId, classId, normalizedName }) {
      return entities.find(
        (entity) =>
          entity.spaceId === spaceId &&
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
        spaceId: input.spaceId,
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
        spaceId: input.spaceId,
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
    registerEntityRoutes(app, { entities, authenticator, spaces });

    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { space_id: "sp-public", class: "Person", name: "Alice" },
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
      spaces,
    });

    const response = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { space_id: "sp-public", class: "Person", name: "Alice", clas: "typo" },
    });

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("requires space_id when listing", async () => {
    const app = server();
    registerEntityRoutes(app, {
      entities: new EntityService(entityRepository(), ontology),
      authenticator,
      spaces,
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
      facts: new FactService(factRepository(), repo, ontology),
      entities,
      authenticator,
      spaces,
    });

    await entities.create({ orgId: 1, spaceId: 2, class: "Person", name: "Alice", createdBy: 9 });

    const response = await app.inject({
      method: "POST",
      url: "/v3/facts",
      payload: {
        space_id: "sp-public",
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
});
