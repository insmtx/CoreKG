import { describe, expect, it } from "vitest";
import {
  allowAllPluginGate,
  AppError,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
  createServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import { semanticGraphManifest } from "../src/plugins/semantic-graph-plugin.js";
import type { EntityService } from "../src/application/entity-service.js";
import type { EventService } from "../src/application/event-service.js";
import type { FactService } from "../src/application/fact-service.js";
import type { GraphOntologyService } from "../src/application/graph-ontology-service.js";
import type { GraphImportService } from "../src/application/graph-import-service.js";
import type { GraphService } from "../src/application/graph-service.js";
import type { RecognitionService } from "../src/application/recognition-service.js";
import type { RelationService } from "../src/application/relation-service.js";
import type { ResolutionService } from "../src/application/resolution-service.js";
import type { ResolutionGenerationService } from "../src/application/resolution-generation.js";
import { registerEntityRoutes } from "../src/interfaces/entity.routes.js";
import { registerEventRoutes } from "../src/interfaces/event.routes.js";
import { registerFactRoutes } from "../src/interfaces/fact.routes.js";
import { registerGraphRoutes } from "../src/interfaces/graph.routes.js";
import { registerRecognitionRoutes } from "../src/interfaces/recognition.routes.js";
import { registerRelationRoutes } from "../src/interfaces/relation.routes.js";
import { registerResolutionRoutes } from "../src/interfaces/resolution.routes.js";
import type {
  Authenticator,
  Authorizer,
  NamespaceDirectory,
  ReadableNamespaces,
} from "../src/interfaces/http.js";
import { fakeAuthority } from "./support/acl.js";

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const deniedAuthenticator: Authenticator = {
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
const namespaceDirectory: NamespaceDirectory = {
  resolve: async (_orgId, ids) => ids.map(() => 2),
};
const readableNamespaces: ReadableNamespaces = {
  readNamespaceIds: async () => [2],
};
const authority = fakeAuthority();

const disabledGate: NamespacePluginGate = {
  isEnabled: async () => false,
  isAnyEnabled: async () => false,
  requireEnabled: async (_ns, key) => {
    throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
  },
};

const date = new Date("2026-01-01T00:00:00Z");

function server(
  gate: NamespacePluginGate,
  authorizer: Authorizer = allowed,
  auth: Authenticator = authenticator,
) {
  const calls: string[] = [];
  const gatewayCalls: unknown[] = [];
  let graphCreateInput: Record<string, unknown> | undefined;
  const graphRow = {
    id: 1, publicId: "g1", orgId: 1, namespaceId: 2, namespacePublicId: "ns1",
    ontologyId: 3, ontologyPublicId: "o1", ontologyVersion: 1, name: "g1",
    description: "", status: "active", createdBy: 9, createdAt: date, updatedAt: date,
  };
  const graphs = {
    async create(input: Record<string, unknown>) {
      calls.push("graph");
      graphCreateInput = input;
      return { ...graphRow, status: "draft" };
    },
    async get() {
      return graphRow;
    },
    async list() {
      return { items: [], nextCursor: null };
    },
    async update() {
      calls.push("graph-update");
      return graphRow;
    },
    async archive() {
      calls.push("graph-archive");
    },
  } as unknown as GraphService;
  const entity = {
    id: 10, publicId: "ent1", orgId: 1, namespaceId: 2, classId: 11, className: "Person",
    canonicalName: "Alice", normalizedName: "alice", properties: {}, visibility: "space",
    mergedInto: null, mergedIntoPublicId: null, version: 1, status: "draft", confidence: 1,
  };
  const entities = {
    async create() {
      calls.push("entity");
      return entity;
    },
    async get() {
      return entity;
    },
    async list() {
      return { items: [entity], nextCursor: null };
    },
    async update() {
      calls.push("entity-update");
      return entity;
    },
  } as unknown as EntityService;
  const relation = {
    id: 20, publicId: "rel1", orgId: 1, namespaceId: 2, subjectId: 10, subjectPublicId: "ent1",
    relationTypeId: 30, relationTypeName: "works_at", objectId: 11, objectPublicId: "ent2",
    properties: {}, validFrom: date, validTo: null, visibility: "space", status: "draft",
    confidence: 1, version: 1,
  };
  const relations = {
    async create() {
      calls.push("relation");
      return relation;
    },
    async list() {
      return { items: [relation], nextCursor: null };
    },
    async update() {
      calls.push("relation-update");
      return relation;
    },
  } as unknown as RelationService;
  const fact = {
    id: 40, publicId: "fct1", orgId: 1, namespaceId: 2, subjectId: 10, subjectPublicId: "ent1",
    predicate: "age", value: { type: "number", value: 42 }, validFrom: date, validTo: null,
    recordedAt: date, visibility: "space", status: "draft",
  };
  const facts = {
    async create() {
      calls.push("fact");
      return fact;
    },
    async list() {
      return { items: [fact], nextCursor: null };
    },
    async conflicts() {
      return [];
    },
  } as unknown as FactService;
  const knowledgeEvent = {
    id: 50, publicId: "evt1", orgId: 1, namespaceId: 2, subjectId: 10, subjectPublicId: "ent1",
    eventType: "purchase", occurredAt: date, recordedAt: date, properties: {},
    visibility: "space", status: "draft", confidence: 1,
  };
  const events = {
    async create() {
      calls.push("event");
      return knowledgeEvent;
    },
    async list() {
      return { items: [knowledgeEvent], nextCursor: null };
    },
  } as unknown as EventService;
  const resolutions = {
    async candidates() {
      return [];
    },
    async candidateNamespace() {
      return 2;
    },
    async entityNamespace() {
      return 2;
    },
    async merge() {
      calls.push("merge");
    },
    async reject() {
      calls.push("reject");
    },
    async split() {
      calls.push("split");
    },
  } as unknown as ResolutionService;
  const generation = {
    async generate() {
      calls.push("resolution-generate");
      return { created: 0, updated: 0, skipped: 0, queued: false };
    },
  } as unknown as ResolutionGenerationService;
  const recognitions = {
    async recognize() {
      calls.push("recognize");
      return { items: [{ name: "Material", description: "", properties: [] }] };
    },
  } as unknown as RecognitionService;
  const imports = {
    async preview() {
      calls.push("import-preview");
      gatewayCalls.push({ scene: "qa" });
      return { items: [], total: 0 };
    },
    async bulkCreate(input: { items: unknown[] }) {
      calls.push("import-bulk");
      return { created: input.items.length, node_ids: [] };
    },
  } as unknown as GraphImportService;
  const ontology = {
    async view() {
      return {
        version: 1,
        tags: [{ tag: { id: 12, name: "Person", description: "" }, properties: [] }],
        edges: [{ id: 13, name: "works_at", subjectClassId: 12, objectClassId: 12 }],
      };
    },
    async createTag() {
      calls.push("tag");
      return { tag: { id: 12, name: "Person", description: "" }, properties: [] };
    },
    async applyTemplates() {
      calls.push("template");
    },
  } as unknown as GraphOntologyService;

  const app = createServer({
    service: "semantic-plugin-gate-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerGraphRoutes(app, {
    graphs,
    ontology,
    entities,
    relations,
    imports,
    authenticator: auth,
    authorizer,
    namespaceDirectory,
    readableNamespaces,
    gate,
  });
  registerEntityRoutes(app, { entities, authenticator: auth, authorizer, authority, namespaceDirectory, gate });
  registerRelationRoutes(app, {
    relations,
    entities,
    authenticator: auth,
    authorizer,
    authority,
    namespaceDirectory,
    gate,
  });
  registerFactRoutes(app, {
    facts,
    entities,
    authenticator: auth,
    authorizer,
    authority,
    namespaceDirectory,
    gate,
  });
  registerEventRoutes(app, {
    events,
    entities,
    authenticator: auth,
    authorizer,
    authority,
    namespaceDirectory,
    gate,
  });
  registerResolutionRoutes(app, {
    resolutions,
    generation,
    graphs,
    authenticator: auth,
    authorizer,
    authority,
    namespaceDirectory,
    gate,
  });
  registerRecognitionRoutes(app, {
    recognitions,
    authenticator: auth,
    namespaceDirectory,
    gate,
  });
  return { app, calls, gatewayCalls, inputOf: () => graphCreateInput };
}

describe("semanticGraphManifest", () => {
  it("declares the graph capability", () => {
    expect(semanticGraphManifest.key).toBe("semantic.graph");
    expect(semanticGraphManifest.version).toBe("1.0.0");
    expect(semanticGraphManifest.kinds).toEqual(["capability"]);
    expect(semanticGraphManifest.resourceTypes).toEqual([
      "graph",
      "entity",
      "relation",
      "fact",
      "event",
      "ontology",
      "candidate",
      "review",
    ]);
    expect(semanticGraphManifest.ui).toEqual({ entry: "graph" });
    expect(semanticGraphManifest.inputs).toEqual([]);
    expect(semanticGraphManifest.outputs).toEqual([]);
    expect(semanticGraphManifest.defaultEnabled).toBe(true);
    expect(semanticGraphManifest.configSchema.safeParse({}).success).toBe(true);
    expect(semanticGraphManifest.configSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it("declares the smart import target for graph", () => {
    expect(semanticGraphManifest.import).toEqual({
      formats: ["txt", "csv", "xlsx"],
      maxFileBytes: IMPORT_MAX_FILE_BYTES,
      maxTextChars: IMPORT_MAX_TEXT_CHARS,
      maxItems: IMPORT_MAX_ITEMS,
      targets: [
        {
          key: "graph",
          previewPath: "/v3/graphs/:id/import/preview",
          bulkPath: "/v3/graphs/:id/import/bulk",
        },
      ],
    });
  });
});

describe("semantic route gating with semantic.graph disabled", () => {
  it("blocks POST /v3/graphs without touching the service", async () => {
    const { app, calls } = server(disabledGate);
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs",
      payload: { name: "g1", namespace_id: "ns1" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:semantic.graph",
    });
    expect(calls).toEqual([]);
    await app.close();
  });

  it("keeps graph reads available", async () => {
    const { app } = server(disabledGate);
    const one = await app.inject({ method: "GET", url: "/v3/graphs/g1" });
    expect(one.statusCode).toBe(200);
    const list = await app.inject({ method: "GET", url: "/v3/graphs" });
    expect(list.statusCode).toBe(200);
    const tags = await app.inject({ method: "GET", url: "/v3/graphs/g1/tags" });
    expect(tags.statusCode).toBe(200);
    await app.close();
  });

  it("blocks graph-scoped writes and keeps their reads open", async () => {
    const { app, calls } = server(disabledGate);
    const tag = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/tags",
      payload: { name: "Person" },
    });
    expect(tag.statusCode).toBe(409);
    const template = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/template",
      payload: { tags: [], edges: [] },
    });
    expect(template.statusCode).toBe(409);
    const patch = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1",
      payload: { name: "renamed" },
    });
    expect(patch.statusCode).toBe(409);
    const archive = await app.inject({ method: "DELETE", url: "/v3/graphs/g1" });
    expect(archive.statusCode).toBe(409);
    expect(calls).toEqual([]);
    await app.close();
  });

  it("blocks graph import preview and bulk without calling the model or service", async () => {
    const { app, calls, gatewayCalls } = server(disabledGate);
    const preview = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/preview",
      payload: { text: "Alice works_at Acme" },
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:semantic.graph",
    });
    const bulk = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/import/bulk",
      payload: {
        items: [
          {
            subject: "Alice",
            subject_class: "Person",
            relation: "works_at",
            object: "Acme",
            object_class: "Organization",
          },
        ],
      },
    });
    expect(bulk.statusCode).toBe(409);
    expect(calls).toEqual([]);
    expect(gatewayCalls).toEqual([]);
    await app.close();
  });

  it("blocks entity/relation/fact/event writes and keeps reads open", async () => {
    const { app, calls } = server(disabledGate);
    const entity = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "ns1", class: "Person", name: "Alice" },
    });
    expect(entity.statusCode).toBe(409);
    const entityList = await app.inject({
      method: "GET",
      url: "/v3/entities?namespace_id=ns1",
    });
    expect(entityList.statusCode).toBe(200);
    const relation = await app.inject({
      method: "POST",
      url: "/v3/relations",
      payload: { namespace_id: "ns1", subject_id: "ent1", type: "works_at", object_id: "ent1" },
    });
    expect(relation.statusCode).toBe(409);
    const relationList = await app.inject({
      method: "GET",
      url: "/v3/relations?namespace_id=ns1",
    });
    expect(relationList.statusCode).toBe(200);
    const fact = await app.inject({
      method: "POST",
      url: "/v3/facts",
      payload: {
        namespace_id: "ns1",
        subject_id: "ent1",
        predicate: "age",
        value: { type: "number", value: 42 },
      },
    });
    expect(fact.statusCode).toBe(409);
    const factList = await app.inject({ method: "GET", url: "/v3/facts?namespace_id=ns1" });
    expect(factList.statusCode).toBe(200);
    const event = await app.inject({
      method: "POST",
      url: "/v3/events",
      payload: {
        namespace_id: "ns1",
        subject_id: "ent1",
        event_type: "purchase",
        occurred_at: "2026-01-01T00:00:00Z",
      },
    });
    expect(event.statusCode).toBe(409);
    const eventList = await app.inject({ method: "GET", url: "/v3/events?namespace_id=ns1" });
    expect(eventList.statusCode).toBe(200);
    expect(calls).toEqual([]);
    await app.close();
  });

  it("blocks resolution writes and always gates recognitions", async () => {
    const { app, calls } = server(disabledGate);
    const merge = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: { reason: "same" },
    });
    expect(merge.statusCode).toBe(409);
    const split = await app.inject({
      method: "POST",
      url: "/v3/entities/ent1/split",
      payload: { names: ["A", "B"], reason: "distinct" },
    });
    expect(split.statusCode).toBe(409);
    const generate = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/resolutions/generate",
      payload: {},
    });
    expect(generate.statusCode).toBe(409);
    const candidates = await app.inject({
      method: "GET",
      url: "/v3/resolutions/candidates?namespace_id=ns1",
    });
    expect(candidates.statusCode).toBe(200);
    const recognize = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "Material", namespace_id: "ns1" },
    });
    expect(recognize.statusCode).toBe(409);
    const recognizeNoNamespace = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "Material" },
    });
    expect(recognizeNoNamespace.statusCode).toBe(400);
    expect(calls).toEqual([]);
    await app.close();
  });

  it("keeps permission checks ahead of the plugin gate", async () => {
    const { app, calls } = server(disabledGate, denied);
    const graphs = await app.inject({
      method: "POST",
      url: "/v3/graphs",
      payload: { name: "g1", namespace_id: "ns1" },
    });
    expect(graphs.statusCode).toBe(403);
    const entities = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "ns1", class: "Person", name: "Alice" },
    });
    expect(entities.statusCode).toBe(403);
    expect(calls).toEqual([]);
    await app.close();
  });

  it("keeps authentication ahead of the plugin gate", async () => {
    const { app } = server(disabledGate, allowed, deniedAuthenticator);
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs",
      payload: { name: "g1", namespace_id: "ns1" },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });
});

describe("semantic route gating with semantic.graph enabled", () => {
  it("mounts a new graph on the resolved existing namespace", async () => {
    const { app, calls, inputOf } = server(allowAllPluginGate);
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs",
      payload: { name: "g1", namespace_id: "ns1" },
    });
    expect(response.statusCode).toBe(200);
    expect(calls).toEqual(["graph"]);
    expect(inputOf()).toMatchObject({ namespaceId: 2, namespacePublicId: "ns1" });
    expect(response.json()).toMatchObject({ public_id: "g1", namespace_id: "ns1" });
    await app.close();
  });

  it("writes entities, facts and tags when the capability is enabled", async () => {
    const { app, calls } = server(allowAllPluginGate);
    const entity = await app.inject({
      method: "POST",
      url: "/v3/entities",
      payload: { namespace_id: "ns1", class: "Person", name: "Alice" },
    });
    expect(entity.statusCode).toBe(200);
    const tag = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/tags",
      payload: { name: "Person" },
    });
    expect(tag.statusCode).toBe(200);
    const fact = await app.inject({
      method: "POST",
      url: "/v3/facts",
      payload: {
        namespace_id: "ns1",
        subject_id: "ent1",
        predicate: "age",
        value: { type: "number", value: 42 },
      },
    });
    expect(fact.statusCode).toBe(200);
    expect(calls).toEqual(["entity", "tag", "fact"]);
    await app.close();
  });
});
