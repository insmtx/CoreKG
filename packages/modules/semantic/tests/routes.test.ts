import { randomBytes } from "node:crypto";
import multipart from "@fastify/multipart";
import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { EntityRepository, FactRepository, OntologyPort } from "../src/application/ports.js";
import { EntityService } from "../src/application/entity-service.js";
import { FactService } from "../src/application/fact-service.js";
import type { GraphImportService } from "../src/application/graph-import-service.js";
import type { GraphOntologyService } from "../src/application/graph-ontology-service.js";
import type { GraphService } from "../src/application/graph-service.js";
import type { RelationService } from "../src/application/relation-service.js";
import type { Entity } from "../src/domain/entity.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import { registerEntityRoutes } from "../src/interfaces/entity.routes.js";
import { registerFactRoutes } from "../src/interfaces/fact.routes.js";
import { registerGraphRoutes } from "../src/interfaces/graph.routes.js";
import type {
  Authenticator,
  Authorizer,
  NamespaceDirectory,
  ReadableNamespaces,
} from "../src/interfaces/http.js";
import { fakeAuthority } from "./support/acl.js";
import { fakeAliasMethods, fakeEntityTransactions, fakeEntityWriteMethods } from "./support/entity-repo.js";
import { emptyGraphQuery, memKnowledgeTransactions } from "./support/knowledge.js";

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const namespaceDirectory: NamespaceDirectory = { resolve: async (_orgId, ids) => ids.map(() => 2) };
const allowed: Authorizer = { require: async () => undefined };
const authority = fakeAuthority();
const denied: Authorizer = {
  require: async () => {
    throw new AppError("forbidden", 403, "denied");
  },
};

const ontology: OntologyPort = {
  resolveClass: async (_ns, ref) =>
    ref.name === "Person" || ref.classId === 10
      ? { classId: 10, classKey: "person", eovId: 100 }
      : undefined,
  resolveRelationType: async () => undefined,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
  resolveFactProperty: async (_ns, _classKey, predicate) =>
    predicate === "age" ? { propertyId: 7, propertyKey: "age", eovId: 100 } : undefined,
  boundEovId: async () => 100,
  effectiveView: async () => undefined,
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
        classKey: input.classKey,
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
    ...fakeAliasMethods(),
    ...fakeEntityWriteMethods(),
  };
}

function entityService(repo: EntityRepository = entityRepository()): EntityService {
  return new EntityService(repo, ontology, authority, fakeEntityTransactions(repo));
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
        effectiveOntologyVersionId: input.effectiveOntologyVersionId,
        propertyKey: input.propertyKey,
        propertyId: input.propertyId,
        value: input.value,
        validFrom: input.validFrom,
        validTo: input.validTo,
        recordedAt: input.recordedAt,
        visibility: input.visibility,
        status: input.status,
        version: 1,
        confidence: input.confidence,
      };
    },
    async findByPublicId() {
      return undefined;
    },
    async findById() {
      return undefined;
    },
    async lockByPublicId() {
      return undefined;
    },
    async update() {
      return undefined;
    },
    async setStatus() {
      return undefined;
    },
    async list() {
      return { items: [], nextCursor: null };
    },
    async listConflicts() {
      return [];
    },
    async listBySubject() {
      return [];
    },
    async findOverlapConflict() {
      return undefined;
    },
    async listRevisions() {
      return { items: [], nextCursor: null };
    },
    async delete() {
      return false;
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

const readableNamespaces: ReadableNamespaces = {
  readNamespaceIds: async () => [2],
};

function multipartForm(file: { name: string; body: string }): {
  payload: Buffer;
  headers: Record<string, string>;
} {
  const boundary = `----corekg${randomBytes(6).toString("hex")}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
        `Content-Type: text/plain\r\n\r\n${file.body}\r\n`,
    ),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  return {
    payload,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

function graphImportServer(authorizer: Authorizer = allowed) {
  const previewCalls: Array<{ orgId: number; graphPublicId: string; text: string }> = [];
  const bulkCalls: Array<{
    orgId: number;
    graphPublicId: string;
    actorId: number;
    items: unknown[];
  }> = [];
  const imports = {
    async preview(input: { orgId: number; graphPublicId: string; text: string }) {
      previewCalls.push(input);
      return { items: [], total: 0 };
    },
    async bulkCreate(input: {
      orgId: number;
      graphPublicId: string;
      actorId: number;
      items: unknown[];
    }) {
      bulkCalls.push(input);
      return { created: input.items.length, node_ids: ["ent-new"] };
    },
  } as unknown as GraphImportService;
  const app = server();
  app.register(multipart);
  registerGraphRoutes(app, {
    graphs: {
      async get(orgId: number, publicId: string) {
        if (orgId !== 1 || publicId !== "g1") {
          throw new AppError("not_found", 404, "graph not found");
        }
        return graphRow;
      },
    } as unknown as GraphService,
    ontology: {} as GraphOntologyService,
    entities: {} as EntityService,
    relations: {} as RelationService,
    imports,
    authenticator,
    authorizer,
    namespaceDirectory,
    readableNamespaces,
  });
  return { app, previewCalls, bulkCalls };
}

describe("graph import routes", () => {
  const item = {
    subject: "Alice",
    subject_class: "Person",
    relation: "works_at",
    object: "Acme",
    object_class: "Organization",
  };

  it("previews JSON text after trimming", async () => {
    const { app, previewCalls } = graphImportServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/preview",
      payload: { text: "  Alice works_at Acme  " },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [], total: 0 });
    expect(previewCalls).toEqual([
      { orgId: 1, graphPublicId: "g1", text: "Alice works_at Acme" },
    ]);
    await app.close();
  });

  it("rejects blank preview text and unknown fields", async () => {
    const { app, previewCalls } = graphImportServer();
    const blank = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/preview",
      payload: { text: "   " },
    });
    expect(blank.statusCode).toBe(400);
    const wrongType = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/preview",
      payload: { text: 123 },
    });
    expect(wrongType.statusCode).toBe(400);
    expect(previewCalls).toEqual([]);
    await app.close();
  });

  it("previews multipart text uploads", async () => {
    const { app, previewCalls } = graphImportServer();
    const form = multipartForm({ name: "notes.txt", body: "Alice works_at Acme" });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/preview",
      payload: form.payload,
      headers: form.headers,
    });
    expect(response.statusCode).toBe(200);
    expect(previewCalls).toEqual([
      { orgId: 1, graphPublicId: "g1", text: "Alice works_at Acme" },
    ]);
    await app.close();
  });

  it("checks write permission before reading multipart files", async () => {
    const { app, previewCalls } = graphImportServer(denied);
    const form = multipartForm({ name: "notes.pdf", body: "%PDF" });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/preview",
      payload: form.payload,
      headers: form.headers,
    });
    expect(response.statusCode).toBe(403);
    expect(previewCalls).toEqual([]);
    await app.close();
  });

  it("rejects unsupported multipart file extensions with graph_import errors", async () => {
    const { app, previewCalls } = graphImportServer();
    const form = multipartForm({ name: "notes.pdf", body: "%PDF" });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/preview",
      payload: form.payload,
      headers: form.headers,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "graph_import_file_unsupported" });
    expect(previewCalls).toEqual([]);
    await app.close();
  });

  it("parses and validates bulk items", async () => {
    const { app, bulkCalls } = graphImportServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/bulk",
      payload: { items: [item] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ created: 1, node_ids: ["ent-new"] });
    expect(bulkCalls).toEqual([
      { orgId: 1, graphPublicId: "g1", actorId: 9, items: [item] },
    ]);

    const invalid = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/bulk",
      payload: { items: [] },
    });
    expect(invalid.statusCode).toBe(400);
    const missing = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/bulk",
      payload: { items: [{ subject: "Alice" }] },
    });
    expect(missing.statusCode).toBe(400);
    expect(bulkCalls).toHaveLength(1);
    await app.close();
  });
});

describe("semantic routes", () => {
  it("creates an entity without leaking internal ids", async () => {
    const app = server();
    const repo = entityRepository();
    const entities = new EntityService(repo, ontology, authority, fakeEntityTransactions(repo));
    registerEntityRoutes(app, { entities, authenticator, authorizer: allowed, authority, namespaceDirectory });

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
      entities: entityService(),
      authenticator,
      authorizer: allowed,
      authority,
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
      entities: entityService(),
      authenticator,
      authorizer: allowed,
      authority,
      namespaceDirectory,
    });

    const response = await app.inject({ method: "GET", url: "/v3/entities" });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("parses a typed fact value and returns its public subject", async () => {
    const app = server();
    const repo = entityRepository();
    const factsRepo = factRepository();
    const entities = new EntityService(repo, ontology, authority, fakeEntityTransactions(repo));
    registerFactRoutes(app, {
      facts: new FactService(
        factsRepo,
        repo,
        ontology,
        authority,
        memKnowledgeTransactions(factsRepo),
        emptyGraphQuery(),
      ),
      entities,
      authenticator,
      authorizer: allowed,
      authority,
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
      entities: entityService(),
      authenticator,
      authorizer: allowed,
      authority,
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
      entities: entityService(),
      authenticator,
      authorizer: denied,
      authority,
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
    const entities = new EntityService(repo, ontology, authority, fakeEntityTransactions(repo));
    const fact = {
      id: 1,
      publicId: "fct1",
      orgId: 1,
      namespaceId: 2,
      subjectId: 1,
      subjectPublicId: "ent-created",
      predicate: "age",
      effectiveOntologyVersionId: 100,
      propertyKey: "age",
      propertyId: 7,
      value: { type: "number" as const, value: 42 },
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: null,
      recordedAt: new Date("2026-01-01T00:00:00Z"),
      visibility: "space" as const,
      status: "published" as const,
      version: 1,
      confidence: null,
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
      facts: new FactService(
        factsRepo,
        repo,
        ontology,
        authority,
        memKnowledgeTransactions(factsRepo),
        emptyGraphQuery(),
      ),
      entities,
      authenticator,
      authorizer: allowed,
      authority,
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
