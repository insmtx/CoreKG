import { describe, expect, it } from "vitest";
import {
  AppError,
  createServer,
  type AppServer,
  type Db,
  type NamespacePluginGate,
} from "@corekg/framework";
import {
  graphBulkPreviewResponseSchema,
  graphBulkResponseSchema,
  graphExportDocumentSchema,
  graphPathsResponseSchema,
  graphSubgraphResponseSchema,
} from "@corekg/contracts";
import type { GraphReadContextAuthority } from "@corekg/permission";
import { EntityService } from "../src/application/entity-service.js";
import { RelationService } from "../src/application/relation-service.js";
import { GraphPathService } from "../src/application/graph-path-service.js";
import { GraphBulkService } from "../src/application/graph-bulk-service.js";
import { GraphExportService, graphExportCsv } from "../src/application/graph-export-service.js";
import type { FactService } from "../src/application/fact-service.js";
import type { EventService } from "../src/application/event-service.js";
import type { GraphService } from "../src/application/graph-service.js";
import type { GraphRepository } from "../src/application/graph-ports.js";
import type { GraphQueryService } from "../src/application/graph-query-service.js";
import type { GraphTemporalService } from "../src/application/graph-temporal-service.js";
import type {
  GraphExploreRepository,
  GraphExportData,
  GraphExportInput,
  GraphPathInput,
  GraphQueryRepository,
  GraphSubgraphInput,
} from "../src/application/graph-query-ports.js";
import type {
  EntityRepository,
  EntityTransactions,
  EventRepository,
  FactRepository,
  OntologyPort,
  RelationRepository,
  RelationTransactions,
} from "../src/application/ports.js";
import type { PublishRecordInput } from "../src/application/knowledge-transactions.js";
import type { Entity } from "../src/domain/entity.js";
import type { Relation } from "../src/domain/relation.js";
import type { Fact } from "../src/domain/fact.js";
import type { KnowledgeEvent } from "../src/domain/event.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import { graphImportItemsFromExport, validateGraphImportItem } from "../src/domain/graph-import.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { registerGraphExploreRoutes } from "../src/interfaces/graph-explore.routes.js";
import { registerGraphRoutes } from "../src/interfaces/graph.routes.js";
import { registerEntityRoutes } from "../src/interfaces/entity.routes.js";
import { registerGraphQueryRoutes } from "../src/interfaces/graph-query.routes.js";
import type { Authenticator, Authorizer, NamespaceDirectory } from "../src/interfaces/http.js";
import { fakeAuthority, fakeCtx } from "./support/acl.js";
import { fakeAliasMethods } from "./support/entity-repo.js";
import { emptyGraphQuery } from "./support/knowledge.js";
import { fakeSnapshots } from "./support/snapshots.js";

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
const graphs = {
  async get(orgId: number, publicId: string) {
    if (orgId !== 1 || publicId !== "g1") {
      throw new AppError("not_found", 404, "graph not found");
    }
    return graphRow;
  },
} as unknown as GraphService;

/** Repository-side fake for the explore/export services (requireGraph). */
const graphRepo = {
  findByPublicId: async (orgId: number, publicId: string) =>
    orgId === 1 && publicId === "g1" ? graphRow : undefined,
} as unknown as GraphRepository;

function server(): AppServer {
  return createServer({
    service: "semantic-explore-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
}

const validFrom = new Date("2026-01-01T00:00:00Z");

function entity(id: number, publicId: string, overrides: Partial<Entity> = {}): Entity {
  return {
    id,
    publicId,
    orgId: 1,
    namespaceId: 2,
    classId: 10,
    classKey: "person",
    className: "Person",
    canonicalName: `Node ${id}`,
    normalizedName: `node ${id}`,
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

function relation(
  id: number,
  publicId: string,
  subjectId: number,
  objectId: number,
  overrides: Partial<Relation> = {},
): Relation {
  return {
    id,
    publicId,
    orgId: 1,
    namespaceId: 2,
    subjectId,
    relationTypeId: 30,
    relationTypeName: "works_at",
    subjectPublicId: `ent-${String.fromCharCode(96 + subjectId)}`,
    objectId,
    objectPublicId: `ent-${String.fromCharCode(96 + objectId)}`,
    properties: {},
    validFrom,
    validTo: null,
    visibility: "space",
    version: 1,
    status: "published",
    ...overrides,
  };
}

function fact(id: number, publicId: string, overrides: Partial<Fact> = {}): Fact {
  return {
    id,
    publicId,
    orgId: 1,
    namespaceId: 2,
    subjectId: 1,
    subjectPublicId: "ent-a",
    predicate: "age",
    effectiveOntologyVersionId: 100,
    propertyKey: "age",
    propertyId: 7,
    value: { type: "number", value: 30 },
    validFrom,
    validTo: null,
    recordedAt: validFrom,
    visibility: "space",
    status: "published",
    version: 1,
    confidence: null,
    ...overrides,
  };
}

function knowledgeEvent(id: number, publicId: string, overrides: Partial<KnowledgeEvent> = {}): KnowledgeEvent {
  return {
    id,
    publicId,
    orgId: 1,
    namespaceId: 2,
    eventType: "joined",
    subjectId: 1,
    subjectPublicId: "ent-a",
    effectiveOntologyVersionId: 100,
    occurredAt: validFrom,
    recordedAt: validFrom,
    properties: {},
    confidence: null,
    visibility: "space",
    status: "published",
    version: 1,
    ...overrides,
  };
}

function ontologyFake(overrides: Partial<OntologyPort> = {}): OntologyPort {
  return {
    resolveClass: async (_ns, ref) =>
      ref.name === "Person" || ref.classId === 10 || ref.name === "person"
        ? { classId: 10, classKey: "person", eovId: 100 }
        : ref.name === "Organization" || ref.classId === 20 || ref.name === "organization"
          ? { classId: 20, classKey: "organization", eovId: 100 }
          : undefined,
    resolveRelationType: async (_ns, ref) =>
      ref.relationTypeId === 30 || ref.name === "works_at"
        ? {
            relationTypeId: 30,
            relationKey: "works_at",
            eovId: 100,
            subjectClassKey: "person",
            objectClassKey: "organization",
          }
        : undefined,
    validateEntity: async () => ({ ok: true, errors: [] }),
    validateRelation: async () => ({ ok: true, errors: [] }),
    validateFact: async () => ({ ok: true, errors: [] }),
    resolveFactProperty: async () => ({ propertyId: 7, propertyKey: "age", eovId: 100 }),
    boundEovId: async () => 100,
    effectiveView: async () => undefined,
    ...overrides,
  };
}

interface ExploreCalls {
  paths: GraphPathInput[];
  subgraph: GraphSubgraphInput[];
  export: GraphExportInput[];
}

function fakeExplore(overrides: Partial<GraphExploreRepository> = {}): {
  repo: GraphExploreRepository;
  calls: ExploreCalls;
} {
  const calls: ExploreCalls = { paths: [], subgraph: [], export: [] };
  const base: GraphExploreRepository = {
    paths: async () => [],
    subgraph: async () => ({ nodes: [], edges: [] }),
    export: async () => exportData(),
    ...overrides,
  };
  // Wrap overrides so every call is recorded even when the result is stubbed.
  const repo: GraphExploreRepository = {
    paths: async (input) => {
      calls.paths.push(input);
      return base.paths(input);
    },
    subgraph: async (input) => {
      calls.subgraph.push(input);
      return base.subgraph(input);
    },
    export: async (input) => {
      calls.export.push(input);
      return base.export(input);
    },
  };
  return { repo, calls };
}

function fakeQuery(nodes: Entity[]): GraphQueryRepository {
  return {
    ...emptyGraphQuery(),
    findNode: async (orgId, namespaceId, publicId) =>
      nodes.find(
        (node) => node.orgId === orgId && node.namespaceId === namespaceId && node.publicId === publicId,
      ),
  };
}

function exportData(overrides: Partial<GraphExportData> = {}): GraphExportData {
  return {
    graph: graphRow,
    entities: [
      {
        entity: entity(2, "ent-b", {
          canonicalName: "Acme",
          classId: 20,
          classKey: "organization",
          className: "Organization",
        }),
        aliases: ["ACME Inc"],
      },
      { entity: entity(1, "ent-a", { canonicalName: "Alice" }), aliases: ["Ally", "Alicia"] },
    ],
    relations: [
      { relation: relation(1, "rel-b", 1, 2), typeKey: "works_at" },
      { relation: relation(2, "rel-a", 2, 1, { relationTypeName: "employs" }), typeKey: null },
    ],
    facts: [fact(2, "fct-b"), fact(1, "fct-a")],
    events: [knowledgeEvent(2, "evt-b"), knowledgeEvent(1, "evt-a")],
    localTags: [
      {
        tag: { id: 20, ontologyId: 3, parentId: null, name: "Organization", description: "", classKey: "organization" },
        properties: [
          { id: 2, classId: 20, name: "industry", type: "string", required: false, enumValues: null },
          { id: 1, classId: 20, name: "headcount", type: "number", required: true, enumValues: null },
        ],
      },
      {
        tag: { id: 10, ontologyId: 3, parentId: null, name: "Person", description: "", classKey: "person" },
        properties: [],
      },
    ],
    localEdges: [
      { id: 31, ontologyId: 3, name: "employs", subjectClassId: 20, objectClassId: 10 },
      { id: 30, ontologyId: 3, name: "works_at", subjectClassId: 10, objectClassId: 20 },
    ],
    inheritedRefs: [
      { layer: "industry", version: 2, ontologyPublicId: "ont-i", familyPublicId: "fam-i" },
      { layer: "platform", version: 1, ontologyPublicId: "ont-p", familyPublicId: null },
    ],
    ...overrides,
  };
}

interface WriteLog {
  records: PublishRecordInput[];
  events: string[];
}

function memEntityTransactions(repo: EntityRepository, log: WriteLog): EntityTransactions {
  return {
    run: (fn) =>
      fn({
        entities: repo,
        publish: async (event) => {
          log.events.push(event.event_type);
          return true;
        },
        publishRecord: async (input) => {
          log.records.push(input);
        },
        snapshots: fakeSnapshots(),
        deleteEvidenceLinks: async () => undefined,
      }),
  };
}

function memRelationTransactions(repo: RelationRepository, log: WriteLog): RelationTransactions {
  return {
    run: (fn) =>
      fn({
        relations: repo,
        publish: async (event) => {
          log.events.push(event.event_type);
          return true;
        },
        publishRecord: async (input) => {
          log.records.push(input);
        },
        snapshots: fakeSnapshots(),
        deleteEvidenceLinks: async () => undefined,
      }),
  };
}

const classNames = new Map<number, string>([
  [10, "Person"],
  [20, "Organization"],
]);

function memEntityRepo(
  initial: Entity[],
  refs: Partial<Awaited<ReturnType<EntityRepository["countReferences"]>>> = {},
): { repo: EntityRepository; entities: Entity[] } {
  const entities = initial.map((item) => ({ ...item }));
  const repo: EntityRepository = {
    findByNaturalKey: async (key) =>
      entities.find(
        (item) =>
          item.namespaceId === key.namespaceId &&
          item.classId === key.classId &&
          item.normalizedName === key.normalizedName,
      ),
    findById: async (id) => entities.find((item) => item.id === id),
    findByPublicId: async (orgId, publicId) =>
      entities.find((item) => item.orgId === orgId && item.publicId === publicId),
    insert: async () => {
      throw new Error("insert is not used in explore tests");
    },
    update: async (input) => {
      const item = entities.find((candidate) => candidate.id === input.id);
      if (item === undefined) return undefined;
      item.classId = input.classId;
      item.classKey = input.classKey;
      item.className = classNames.get(input.classId) ?? item.className;
      item.canonicalName = input.canonicalName;
      item.normalizedName = input.normalizedName;
      item.properties = input.properties;
      if (input.visibility !== undefined) item.visibility = input.visibility;
      item.version += 1;
      return item;
    },
    setStatus: async (input) => {
      const item = entities.find((candidate) => candidate.id === input.id);
      if (item === undefined) return undefined;
      item.status = input.status;
      item.version += 1;
      return item;
    },
    list: async () => ({ items: entities, nextCursor: null }),
    ...fakeAliasMethods(),
    lockByPublicId: async (orgId, publicId) =>
      entities.find((item) => item.orgId === orgId && item.publicId === publicId),
    countReferences: async () => ({
      relations: 0,
      facts: 0,
      events: 0,
      mergedInto: 0,
      resolutionCandidates: 0,
      merges: 0,
      splits: 0,
      ...refs,
    }),
    delete: async (id) => {
      const index = entities.findIndex((item) => item.id === id);
      if (index === -1) return false;
      entities.splice(index, 1);
      return true;
    },
  };
  return { repo, entities };
}

function memRelationRepo(initial: Relation[]): { repo: RelationRepository; relations: Relation[] } {
  const relations = initial.map((item) => ({ ...item }));
  const repo: RelationRepository = {
    insert: async () => {
      throw new Error("insert is not used in explore tests");
    },
    findById: async (id) => relations.find((item) => item.id === id),
    findByPublicId: async (orgId, publicId) =>
      relations.find((item) => item.orgId === orgId && item.publicId === publicId),
    existsTriple: async () => false,
    update: async (input) => {
      const item = relations.find((candidate) => candidate.id === input.id);
      if (item === undefined) return undefined;
      item.relationTypeId = input.relationTypeId;
      item.properties = input.properties;
      item.validFrom = input.validFrom;
      item.validTo = input.validTo;
      if (input.visibility !== undefined) item.visibility = input.visibility;
      item.version += 1;
      return item;
    },
    setStatus: async (input) => {
      const item = relations.find((candidate) => candidate.id === input.id);
      if (item === undefined) return undefined;
      item.status = input.status;
      item.version += 1;
      return item;
    },
    listTouching: async ({ namespaceId, entityId }) =>
      relations.filter(
        (item) =>
          item.namespaceId === namespaceId &&
          (item.subjectId === entityId || item.objectId === entityId),
      ),
    list: async () => ({ items: relations, nextCursor: null }),
    lockByPublicId: async (orgId, publicId) =>
      relations.find((item) => item.orgId === orgId && item.publicId === publicId),
    delete: async (id) => {
      const index = relations.findIndex((item) => item.id === id);
      if (index === -1) return false;
      relations.splice(index, 1);
      return true;
    },
  };
  return { repo, relations };
}

function memFactRepo(initial: Fact[]): FactRepository {
  const facts = initial.map((item) => ({ ...item }));
  return {
    insert: async () => {
      throw new Error("insert is not used in explore tests");
    },
    findById: async (id) => facts.find((item) => item.id === id),
    findByPublicId: async (orgId, publicId) =>
      facts.find((item) => item.orgId === orgId && item.publicId === publicId),
    lockByPublicId: async () => undefined,
    update: async () => undefined,
    setStatus: async () => undefined,
    list: async () => ({ items: [], nextCursor: null }),
    listConflicts: async () => [],
    listBySubject: async ({ namespaceId, subjectId }) =>
      facts.filter((item) => item.namespaceId === namespaceId && item.subjectId === subjectId),
    findOverlapConflict: async () => undefined,
    listRevisions: async () => ({ items: [], nextCursor: null }),
    delete: async () => false,
  };
}

function memEventRepo(initial: KnowledgeEvent[]): EventRepository {
  const events = initial.map((item) => ({ ...item }));
  return {
    insert: async () => {
      throw new Error("insert is not used in explore tests");
    },
    findById: async (id) => events.find((item) => item.id === id),
    findByPublicId: async (orgId, publicId) =>
      events.find((item) => item.orgId === orgId && item.publicId === publicId),
    lockByPublicId: async () => undefined,
    update: async () => undefined,
    setStatus: async () => undefined,
    list: async () => ({ items: [], nextCursor: null }),
    listRevisions: async () => ({ items: [], nextCursor: null }),
    delete: async () => false,
  };
}

interface HarnessOptions {
  nodes?: Entity[];
  entities?: Entity[];
  relations?: Relation[];
  facts?: Fact[];
  events?: KnowledgeEvent[];
  explore?: Partial<GraphExploreRepository>;
  ontology?: OntologyPort;
  authorizer?: Authorizer;
  auth?: Authenticator;
  gate?: NamespacePluginGate;
  refs?: Partial<Awaited<ReturnType<EntityRepository["countReferences"]>>>;
  authority?: GraphReadContextAuthority;
}

function harness(options: HarnessOptions = {}) {
  const authority = options.authority ?? fakeAuthority();
  const ontology = options.ontology ?? ontologyFake();
  const { repo: explore, calls } = fakeExplore(options.explore);
  const entityStore = memEntityRepo(options.entities ?? options.nodes ?? [], options.refs);
  const relationStore = memRelationRepo(options.relations ?? []);
  const factRepo = memFactRepo(options.facts ?? []);
  const eventRepo = memEventRepo(options.events ?? []);
  const log: WriteLog = { records: [], events: [] };
  const entities = new EntityService(
    entityStore.repo,
    ontology,
    authority,
    memEntityTransactions(entityStore.repo, log),
    { relations: relationStore.repo, facts: factRepo },
  );
  const relations = new RelationService(
    relationStore.repo,
    entityStore.repo,
    ontology,
    authority,
    memRelationTransactions(relationStore.repo, log),
  );
  const factCalls: string[] = [];
  const eventCalls: string[] = [];
  const facts = {
    deprecate: async (input: { publicId: string }) => {
      factCalls.push(`deprecate:${input.publicId}`);
      return fact(1, input.publicId);
    },
    delete: async (input: { publicId: string }) => {
      factCalls.push(`delete:${input.publicId}`);
    },
  } as unknown as FactService;
  const events = {
    deprecate: async (input: { publicId: string }) => {
      eventCalls.push(`deprecate:${input.publicId}`);
      return knowledgeEvent(1, input.publicId);
    },
    delete: async (input: { publicId: string }) => {
      eventCalls.push(`delete:${input.publicId}`);
    },
  } as unknown as EventService;
  const bulk = new GraphBulkService({
    entities,
    relations,
    facts,
    events,
    entityRepo: entityStore.repo,
    relationRepo: relationStore.repo,
    factRepo,
    eventRepo,
  });
  const paths = new GraphPathService(graphRepo, explore, fakeQuery(options.nodes ?? []), authority);
  const exports = new GraphExportService(graphRepo, explore, authority);
  const app = server();
  const authorizer = options.authorizer ?? allowed;
  const auth = options.auth ?? authenticator;
  registerGraphExploreRoutes(app, {
    paths,
    bulk,
    exports,
    graphs,
    authenticator: auth,
    authorizer,
    authority,
    ...(options.gate === undefined ? {} : { gate: options.gate }),
  });
  registerEntityRoutes(app, {
    entities,
    authenticator: auth,
    authorizer,
    authority,
    namespaceDirectory,
    ...(options.gate === undefined ? {} : { gate: options.gate }),
  });
  return { app, calls, log, authority, entityStore, relationStore, factCalls, eventCalls };
}

/** Graph PATCH routes over the same in-memory stores as the harness. */
function patchHarness(options: HarnessOptions = {}) {
  const authority = options.authority ?? fakeAuthority();
  const ontology = options.ontology ?? ontologyFake();
  const entityStore = memEntityRepo(options.entities ?? [], options.refs);
  const relationStore = memRelationRepo(options.relations ?? []);
  const log: WriteLog = { records: [], events: [] };
  const entities = new EntityService(
    entityStore.repo,
    ontology,
    authority,
    memEntityTransactions(entityStore.repo, log),
    { relations: relationStore.repo, facts: memFactRepo(options.facts ?? []) },
  );
  const relations = new RelationService(
    relationStore.repo,
    entityStore.repo,
    ontology,
    authority,
    memRelationTransactions(relationStore.repo, log),
  );
  const app = server();
  registerGraphRoutes(app, {
    graphs,
    ontology: {} as never,
    entities,
    relations,
    imports: {} as never,
    authenticator: options.auth ?? authenticator,
    authorizer: options.authorizer ?? allowed,
    namespaceDirectory,
    readableNamespaces: { readNamespaceIds: async () => [2] },
    ...(options.gate === undefined ? {} : { gate: options.gate }),
  });
  return { app, log, entityStore, relationStore };
}

describe("graph paths route", () => {
  const alice = entity(1, "ent-a", { canonicalName: "Alice" });
  const acme = entity(2, "ent-b", { canonicalName: "Acme" });

  it("returns full DTO paths with the truncated signal", async () => {
    const path = { nodes: [alice, acme], edges: [relation(1, "rel-1", 1, 2)] };
    const { app, calls } = harness({
      nodes: [alice, acme],
      explore: { paths: async () => [path] },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-b" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(graphPathsResponseSchema.safeParse(body).success).toBe(true);
    expect(body.truncated).toBe(false);
    expect(body.paths).toHaveLength(1);
    expect(body.paths[0].length).toBe(1);
    expect(body.paths[0].nodes[0]).toMatchObject({ public_id: "ent-a", name: "Alice" });
    expect(body.paths[0].nodes[0]).not.toHaveProperty("id");
    expect(body.paths[0].edges[0]).toMatchObject({ public_id: "rel-1", type: "works_at" });
    expect(calls.paths[0]).toMatchObject({
      orgId: 1,
      namespaceId: 2,
      fromId: 1,
      toId: 2,
      maxDepth: 3,
      limit: 5,
      direction: "both",
      edgeTypeId: null,
      asOf: null,
    });
    await app.close();
  });

  it("rejects out-of-bounds and unknown fields", async () => {
    const { app, calls } = harness({ nodes: [alice, acme] });
    const cases = [
      { from: "ent-a", to: "ent-b", max_depth: 0 },
      { from: "ent-a", to: "ent-b", max_depth: 6 },
      { from: "ent-a", to: "ent-b", limit: 0 },
      { from: "ent-a", to: "ent-b", limit: 21 },
      { from: "ent-a", to: "ent-b", direction: "sideways" },
      { from: "ent-a", to: "ent-b", edge_type_id: 0 },
      { from: "ent-a", to: "ent-b", as_of: "yesterday" },
      { from: "ent-a", to: "ent-b", recorded_as_of: "yesterday" },
      { from: "ent-a" },
      { from: "ent-a", to: "ent-b", dept: 2 },
    ];
    for (const payload of cases) {
      const response = await app.inject({ method: "POST", url: "/v3/graphs/g1/paths", payload });
      expect(response.statusCode).toBe(400);
    }
    expect(calls.paths).toHaveLength(0);
    await app.close();
  });

  it("accepts recorded_as_of as a validated no-op", async () => {
    const { app, calls } = harness({ nodes: [alice, acme] });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-b", recorded_as_of: "2026-01-01T00:00:00Z" },
    });
    expect(response.statusCode).toBe(200);
    expect(calls.paths).toHaveLength(1);
    await app.close();
  });

  it("404s when either endpoint is missing or hidden", async () => {
    const { app } = harness({ nodes: [alice] });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-hidden" },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ message: "node not found" });
    const reverse = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-hidden", to: "ent-a" },
    });
    expect(reverse.statusCode).toBe(404);
    await app.close();
  });

  it("returns the trivial path when from === to", async () => {
    const { app, calls } = harness({ nodes: [alice] });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-a" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      paths: [{ nodes: [expect.objectContaining({ public_id: "ent-a" })], edges: [], length: 0 }],
      truncated: false,
    });
    expect(calls.paths).toHaveLength(0);
    await app.close();
  });

  it("signals truncation on limit overflow and on the depth cap", async () => {
    const short = { nodes: [alice, acme], edges: [relation(1, "rel-1", 1, 2)] };
    const deep = {
      nodes: [alice, entity(3, "ent-c"), entity(4, "ent-d"), acme],
      edges: [
        relation(1, "rel-1", 1, 3),
        relation(2, "rel-2", 3, 4),
        relation(3, "rel-3", 4, 2),
      ],
    };
    const overflow = harness({
      nodes: [alice, acme],
      explore: { paths: async () => [short, short, short] },
    });
    const limited = await overflow.app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-b", limit: 2 },
    });
    expect(limited.json().truncated).toBe(true);
    expect(limited.json().paths).toHaveLength(2);
    await overflow.app.close();

    const capped = harness({ nodes: [alice, acme], explore: { paths: async () => [deep] } });
    const depthCapped = await capped.app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-b", max_depth: 3 },
    });
    expect(depthCapped.json().truncated).toBe(true);
    expect(depthCapped.json().paths).toHaveLength(1);
    await capped.app.close();
  });

  it("fails closed on a forged read context", async () => {
    const { app } = harness({ nodes: [alice, acme] });
    const foreign = await fakeCtx(fakeAuthority(), 2);
    const service = new GraphPathService(graphRepo, fakeExplore().repo, fakeQuery([alice, acme]), fakeAuthority());
    await expect(
      service.paths(foreign, "g1", {
        from: "ent-a",
        to: "ent-b",
        maxDepth: 3,
        limit: 5,
        direction: "both",
        edgeTypeId: null,
        asOf: null,
      }),
    ).rejects.toMatchObject({ code: "permission_denied", status: 403 });
    await app.close();
  });

  it("requires authentication and read authorization", async () => {
    const unauth = harness({ nodes: [alice, acme], auth: unauthenticated });
    const response = await unauth.app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-b" },
    });
    expect(response.statusCode).toBe(401);
    await unauth.app.close();

    const forbidden = harness({ nodes: [alice, acme], authorizer: denied });
    const refused = await forbidden.app.inject({
      method: "POST",
      url: "/v3/graphs/g1/paths",
      payload: { from: "ent-a", to: "ent-b" },
    });
    expect(refused.statusCode).toBe(403);
    await forbidden.app.close();
  });
});

describe("graph subgraph route", () => {
  const alice = entity(1, "ent-a");
  const acme = entity(2, "ent-b");
  const bob = entity(3, "ent-c");

  it("returns nodes/edges with truncated and passes filters through", async () => {
    const { app, calls } = harness({
      nodes: [alice, acme, bob],
      explore: {
        subgraph: async () => ({
          nodes: [alice, acme, bob],
          edges: [relation(1, "rel-1", 1, 2), relation(2, "rel-2", 1, 3)],
        }),
      },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/subgraph",
      payload: {
        start_ids: ["ent-a"],
        depth: 2,
        direction: "out",
        edge_type_id: 30,
        tag_ids: [10],
        as_of: "2026-06-01T00:00:00Z",
        limit: 2,
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(graphSubgraphResponseSchema.safeParse(body).success).toBe(true);
    expect(body.truncated).toBe(true);
    expect(body.nodes.map((node: { public_id: string }) => node.public_id)).toEqual(["ent-a", "ent-b"]);
    // The edge to the excluded node is dropped from the induced subgraph.
    expect(body.edges.map((edge: { public_id: string }) => edge.public_id)).toEqual(["rel-1"]);
    expect(calls.subgraph[0]).toMatchObject({
      startIds: [1],
      depth: 2,
      direction: "out",
      edgeTypeId: 30,
      tagIds: [10],
      limit: 2,
    });
    expect(calls.subgraph[0]?.asOf?.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    await app.close();
  });

  it("rejects bounds, duplicates and unknown fields", async () => {
    const { app, calls } = harness({ nodes: [alice] });
    const cases = [
      { start_ids: [] },
      { start_ids: Array.from({ length: 51 }, (_v, i) => `ent-${i}`) },
      { start_ids: ["ent-a", "ent-a"] },
      { start_ids: ["ent-a"], depth: 0 },
      { start_ids: ["ent-a"], depth: 4 },
      { start_ids: ["ent-a"], limit: 0 },
      { start_ids: ["ent-a"], limit: 501 },
      { start_ids: ["ent-a"], tag_ids: [0] },
      { start_ids: ["ent-a"], extra: true },
    ];
    for (const payload of cases) {
      const response = await app.inject({ method: "POST", url: "/v3/graphs/g1/subgraph", payload });
      expect(response.statusCode).toBe(400);
    }
    expect(calls.subgraph).toHaveLength(0);
    await app.close();
  });

  it("404s when any start is hidden or missing and dedupes starts", async () => {
    const { app, calls } = harness({
      nodes: [alice, acme],
      explore: { subgraph: async () => ({ nodes: [alice], edges: [] }) },
    });
    const hidden = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/subgraph",
      payload: { start_ids: ["ent-a", "ent-hidden"] },
    });
    expect(hidden.statusCode).toBe(404);
    expect(calls.subgraph).toHaveLength(0);

    const ok = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/subgraph",
      payload: { start_ids: ["ent-a", "ent-b"] },
    });
    expect(ok.statusCode).toBe(200);
    expect(calls.subgraph[0]?.startIds).toEqual([1, 2]);
    await app.close();
  });

  it("keeps legacy neighbors/query responses unchanged (no truncated)", async () => {
    const app = server();
    const authority = fakeAuthority();
    registerGraphQueryRoutes(app, {
      graphs,
      query: {
        neighbors: async () => ({ nodes: [alice], edges: [] }),
      } as unknown as GraphQueryService,
      temporal: {} as GraphTemporalService,
      authenticator,
      authority,
    });
    const legacy = await app.inject({ method: "POST", url: "/v3/graphs/g1/query", payload: { start: "ent-a" } });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).toEqual({ nodes: [expect.objectContaining({ public_id: "ent-a" })], edges: [] });
    expect(legacy.json()).not.toHaveProperty("truncated");
    await app.close();
  });
});

describe("class and visibility PATCH", () => {
  const alice = entity(1, "ent-a", { canonicalName: "Alice", normalizedName: "alice" });
  const acme = entity(2, "ent-b", {
    canonicalName: "Acme",
    normalizedName: "acme",
    classId: 20,
    classKey: "organization",
    className: "Organization",
  });
  const worksAt = relation(1, "rel-1", 1, 2, { subjectPublicId: "ent-a", objectPublicId: "ent-b" });

  it("blocks a class change that breaks a touching relation with affected details", async () => {
    const ontology = ontologyFake({
      validateRelation: async (input) =>
        input.subjectClassKey === "organization"
          ? {
              ok: false,
              errors: [{ code: "class_mismatch", field: "subject", message: "works_at requires a Person subject" }],
            }
          : { ok: true, errors: [] },
    });
    const { app, entityStore } = patchHarness({ entities: [alice, acme], relations: [worksAt], ontology });
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { class: "Organization" },
    });
    expect(response.statusCode).toBe(409);
    const body = response.json();
    expect(body.code).toBe("class_change_blocked");
    expect(body.details.affected).toEqual([
      {
        target_type: "relation",
        public_id: "rel-1",
        reasons: ["works_at requires a Person subject"],
      },
    ]);
    expect(entityStore.entities[0]?.classKey).toBe("person");
    expect(entityStore.entities[0]?.version).toBe(1);
    await app.close();
  });

  it("blocks a class change that breaks a published fact", async () => {
    const ontology = ontologyFake({
      validateFact: async () => ({
        ok: false,
        errors: [{ code: "unknown_property", field: "age", message: "Organization has no age property" }],
      }),
    });
    const { app } = patchHarness({
      entities: [alice],
      facts: [fact(1, "fct-1", { subjectId: 1 })],
      ontology,
    });
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { class: "Organization" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().details.affected).toEqual([
      { target_type: "fact", public_id: "fct-1", reasons: ["Organization has no age property"] },
    ]);
    await app.close();
  });

  it("applies a compatible class change and re-stamps the class", async () => {
    const { app, log, entityStore } = patchHarness({ entities: [alice] });
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { class: "Organization" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ public_id: "ent-a", class: "Organization" });
    expect(entityStore.entities[0]?.classId).toBe(20);
    expect(log.records.map((record) => record.action)).toEqual(["update"]);
    expect(log.events).toContain("entity.updated");
    await app.close();
  });

  it("resolves the class by logical key and 400s on unknown classes", async () => {
    const { app } = patchHarness({ entities: [alice] });
    const byKey = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { class: "organization" },
    });
    expect(byKey.statusCode).toBe(200);
    const unknown = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { class: "Spaceship" },
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({ message: "unknown class" });
    await app.close();
  });

  it("keeps same-class rule violations at 422", async () => {
    const ontology = ontologyFake({
      validateEntity: async () => ({
        ok: false,
        errors: [
          {
            code: "ontology_rule_violation",
            field: "properties",
            ruleId: 5,
            ruleKind: "property_range",
            message: "age out of range",
            objectType: "entity",
          },
        ],
      }),
    });
    const { app } = patchHarness({ entities: [alice], ontology });
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { properties: { age: 200 } },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().code).toBe("ontology_rule_violation");
    await app.close();
  });

  it("patches node visibility with a publish record and outbox event", async () => {
    const { app, log, entityStore } = patchHarness({ entities: [alice] });
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { visibility: "restricted" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().visibility).toBe("restricted");
    expect(entityStore.entities[0]?.visibility).toBe("restricted");
    expect(log.records.map((record) => record.action)).toEqual(["update"]);
    expect(log.events).toContain("entity.updated");
    await app.close();
  });

  it("patches relation visibility and preserves validity fields", async () => {
    const { app, log, relationStore } = patchHarness({ entities: [alice, acme], relations: [worksAt] });
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/relations/rel-1",
      payload: { visibility: "restricted", valid_to: "2026-12-31T00:00:00Z" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ public_id: "rel-1", visibility: "restricted" });
    expect(response.json().valid_to).toBe("2026-12-31T00:00:00.000Z");
    expect(relationStore.relations[0]?.visibility).toBe("restricted");
    expect(log.records.map((record) => record.action)).toEqual(["update"]);
    await app.close();
  });

  it("patches /v3/entities/:id with class and visibility", async () => {
    const { app, entityStore } = harness({ entities: [alice] });
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/entities/ent-a",
      payload: { visibility: "restricted" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ public_id: "ent-a", visibility: "restricted" });
    expect(entityStore.entities[0]?.visibility).toBe("restricted");
    await app.close();
  });

  it("rejects unknown PATCH fields and enforces write auth + gate", async () => {
    const { app } = patchHarness({ entities: [alice] });
    const unknown = await app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { clas: "Person" },
    });
    expect(unknown.statusCode).toBe(400);
    await app.close();

    const forbidden = patchHarness({ entities: [alice], authorizer: denied });
    const refused = await forbidden.app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { visibility: "restricted" },
    });
    expect(refused.statusCode).toBe(403);
    await forbidden.app.close();

    const gated = patchHarness({ entities: [alice], gate: disabledGate });
    const disabled = await gated.app.inject({
      method: "PATCH",
      url: "/v3/graphs/g1/nodes/ent-a",
      payload: { visibility: "restricted" },
    });
    expect(disabled.statusCode).toBe(409);
    await gated.app.close();
  });
});

describe("bulk preview and execute", () => {
  const alice = entity(1, "ent-a", { canonicalName: "Alice", normalizedName: "alice" });
  const acme = entity(2, "ent-b", {
    canonicalName: "Acme",
    normalizedName: "acme",
    classId: 20,
    classKey: "organization",
    className: "Organization",
  });

  it("previews per-item executability without writing", async () => {
    const { app, log, entityStore } = harness({ entities: [alice] });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk/preview",
      payload: { op: "deprecate", target_type: "entity", ids: ["ent-a", "ent-missing"] },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(graphBulkPreviewResponseSchema.safeParse(body).success).toBe(true);
    expect(body.items).toEqual([
      { public_id: "ent-a", executable: true, code: null, message: null, affected: [] },
      {
        public_id: "ent-missing",
        executable: false,
        code: "not_found",
        message: "entity not found",
        affected: [],
      },
    ]);
    expect(log.records).toHaveLength(0);
    expect(entityStore.entities[0]?.status).toBe("published");
    await app.close();
  });

  it("previews delete blockers with reference counts in the message", async () => {
    const { app } = harness({ entities: [alice], refs: { relations: 2, facts: 1 } });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk/preview",
      payload: { op: "delete", target_type: "entity", ids: ["ent-a"] },
    });
    expect(response.statusCode).toBe(200);
    const item = response.json().items[0];
    expect(item.executable).toBe(false);
    expect(item.code).toBe("object_in_use");
    expect(item.message).toContain("relations: 2");
    expect(item.message).toContain("facts: 1");
    await app.close();
  });

  it("previews class-change blockers with affected objects", async () => {
    const ontology = ontologyFake({
      validateRelation: async () => ({
        ok: false,
        errors: [{ code: "class_mismatch", field: "subject", message: "works_at requires a Person subject" }],
      }),
    });
    const { app } = harness({
      entities: [alice, acme],
      relations: [relation(1, "rel-1", 1, 2, { subjectPublicId: "ent-a", objectPublicId: "ent-b" })],
      ontology,
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk/preview",
      payload: { op: "update_class", target_type: "entity", ids: ["ent-a"], patch: { class: "Organization" } },
    });
    expect(response.statusCode).toBe(200);
    const item = response.json().items[0];
    expect(item.executable).toBe(false);
    expect(item.code).toBe("class_change_blocked");
    expect(item.affected).toEqual([
      { target_type: "relation", public_id: "rel-1", reasons: ["works_at requires a Person subject"] },
    ]);
    await app.close();
  });

  it("rejects invalid combos, duplicate ids and oversized batches", async () => {
    const { app } = harness({ entities: [alice] });
    const cases = [
      { op: "update_class", target_type: "relation", ids: ["ent-a"], patch: { class: "Organization" } },
      { op: "update_class", target_type: "entity", ids: ["ent-a"] },
      { op: "update_visibility", target_type: "fact", ids: ["ent-a"], patch: { visibility: "restricted" } },
      { op: "update_visibility", target_type: "entity", ids: ["ent-a"] },
      { op: "deprecate", target_type: "entity", ids: ["ent-a"], patch: { visibility: "restricted" } },
      { op: "delete", target_type: "entity", ids: ["ent-a", "ent-a"] },
      { op: "deprecate", target_type: "entity", ids: [] },
      {
        op: "deprecate",
        target_type: "entity",
        ids: Array.from({ length: 201 }, (_v, i) => `ent-${i}`),
      },
      { op: "merge", target_type: "entity", ids: ["ent-a"] },
    ];
    for (const payload of cases) {
      for (const url of ["/v3/graphs/g1/bulk/preview", "/v3/graphs/g1/bulk"]) {
        const response = await app.inject({ method: "POST", url, payload });
        expect(response.statusCode).toBe(400);
      }
    }
    await app.close();
  });

  it("defaults update_visibility to partial with succeeded/failed details", async () => {
    const { app, entityStore } = harness({ entities: [alice] });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk",
      payload: {
        op: "update_visibility",
        target_type: "entity",
        ids: ["ent-a", "ent-missing"],
        patch: { visibility: "restricted" },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(graphBulkResponseSchema.safeParse(body).success).toBe(true);
    expect(body.succeeded).toEqual(["ent-a"]);
    expect(body.failed).toEqual([
      { public_id: "ent-missing", code: "not_found", message: "entity not found", affected: [] },
    ]);
    expect(entityStore.entities[0]?.visibility).toBe("restricted");
    await app.close();
  });

  it("defaults deprecate to all-or-nothing: any blocker refuses the whole batch", async () => {
    const { app, entityStore, log } = harness({ entities: [alice] });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk",
      payload: { op: "deprecate", target_type: "entity", ids: ["ent-a", "ent-missing"] },
    });
    expect(response.statusCode).toBe(409);
    const body = response.json();
    expect(body.code).toBe("bulk_blocked");
    expect(body.details.failed).toEqual([
      { public_id: "ent-missing", code: "not_found", message: "entity not found", affected: [] },
    ]);
    expect(entityStore.entities[0]?.status).toBe("published");
    expect(log.records).toHaveLength(0);
    await app.close();
  });

  it("executes a clean deprecate batch with records and idempotent re-runs", async () => {
    const { app, entityStore, log } = harness({ entities: [alice] });
    const payload = { op: "deprecate", target_type: "entity", ids: ["ent-a"] };
    const first = await app.inject({ method: "POST", url: "/v3/graphs/g1/bulk", payload });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ succeeded: ["ent-a"], failed: [] });
    expect(entityStore.entities[0]?.status).toBe("deprecated");
    expect(log.records.map((record) => record.action)).toEqual(["deprecate"]);
    expect(log.events).toContain("entity.updated");

    const again = await app.inject({ method: "POST", url: "/v3/graphs/g1/bulk", payload });
    expect(again.statusCode).toBe(200);
    expect(again.json().succeeded).toEqual(["ent-a"]);
    expect(log.records).toHaveLength(1);
    await app.close();
  });

  it("mode partial deprecate returns per-item failures instead of refusing", async () => {
    const { app, entityStore } = harness({ entities: [alice] });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk",
      payload: { op: "deprecate", target_type: "entity", ids: ["ent-a", "ent-missing"], mode: "partial" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().succeeded).toEqual(["ent-a"]);
    expect(response.json().failed[0]).toMatchObject({ public_id: "ent-missing", code: "not_found" });
    expect(entityStore.entities[0]?.status).toBe("deprecated");
    await app.close();
  });

  it("routes fact/event deprecate and delete through their services", async () => {
    const { app, factCalls, eventCalls } = harness({
      facts: [fact(1, "fct-1")],
      events: [knowledgeEvent(1, "evt-1")],
    });
    const deprecate = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk",
      payload: { op: "deprecate", target_type: "fact", ids: ["fct-1"] },
    });
    expect(deprecate.statusCode).toBe(200);
    const remove = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk",
      payload: { op: "delete", target_type: "event", ids: ["evt-1"] },
    });
    expect(remove.statusCode).toBe(200);
    expect(factCalls).toEqual(["deprecate:fct-1"]);
    expect(eventCalls).toEqual(["delete:evt-1"]);
    await app.close();
  });

  it("update ops refuse merged ids in execute exactly like preview", async () => {
    const merged = entity(3, "ent-m", { mergedInto: 1, mergedIntoPublicId: "ent-a" });
    const { app, entityStore, log } = harness({ entities: [alice, merged] });
    const payload = {
      op: "update_visibility",
      target_type: "entity",
      ids: ["ent-m"],
      patch: { visibility: "restricted" },
    };
    const preview = await app.inject({ method: "POST", url: "/v3/graphs/g1/bulk/preview", payload });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().items[0]).toMatchObject({
      public_id: "ent-m",
      executable: false,
      code: "conflict_state",
      message: "entity is merged",
    });
    const executed = await app.inject({ method: "POST", url: "/v3/graphs/g1/bulk", payload });
    expect(executed.statusCode).toBe(200);
    expect(executed.json()).toEqual({
      succeeded: [],
      failed: [{ public_id: "ent-m", code: "conflict_state", message: "entity is merged", affected: [] }],
    });
    // Neither the merged row nor the canonical merge target was edited.
    expect(entityStore.entities.map((item) => item.visibility)).toEqual(["space", "space"]);
    expect(log.records).toHaveLength(0);
    await app.close();
  });

  it("refuses merged entities and enforces write auth + gate", async () => {
    const merged = entity(3, "ent-m", { mergedInto: 1, mergedIntoPublicId: "ent-a" });
    const { app } = harness({ entities: [alice, merged] });
    const preview = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk/preview",
      payload: { op: "deprecate", target_type: "entity", ids: ["ent-m"] },
    });
    expect(preview.json().items[0]).toMatchObject({ executable: false, code: "conflict_state" });
    await app.close();

    const forbidden = harness({ entities: [alice], authorizer: denied });
    const refused = await forbidden.app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk",
      payload: { op: "deprecate", target_type: "entity", ids: ["ent-a"] },
    });
    expect(refused.statusCode).toBe(403);
    await forbidden.app.close();

    const gated = harness({ entities: [alice], gate: disabledGate });
    const disabled = await gated.app.inject({
      method: "POST",
      url: "/v3/graphs/g1/bulk",
      payload: { op: "deprecate", target_type: "entity", ids: ["ent-a"] },
    });
    expect(disabled.statusCode).toBe(409);
    await gated.app.close();
  });
});

describe("graph export", () => {
  it("exports a stable public-id-only JSON document", async () => {
    const { app, calls } = harness();
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/export" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(graphExportDocumentSchema.safeParse(body).success).toBe(true);
    expect(body.schema_version).toBe(1);
    expect(body.graph).toEqual({ public_id: "g1", name: "g1", description: "" });
    expect(body.entities.map((item: { public_id: string }) => item.public_id)).toEqual(["ent-a", "ent-b"]);
    expect(body.entities[0].aliases).toEqual(["Alicia", "Ally"]);
    expect(body.relations.map((item: { public_id: string }) => item.public_id)).toEqual(["rel-a", "rel-b"]);
    expect(body.relations[0].type_key).toBeNull();
    expect(body.facts.map((item: { public_id: string }) => item.public_id)).toEqual(["fct-a", "fct-b"]);
    expect(body.events.map((item: { public_id: string }) => item.public_id)).toEqual(["evt-a", "evt-b"]);
    expect(body.ontologies.local.tags.map((tag: { key: string }) => tag.key)).toEqual(["organization", "person"]);
    expect(body.ontologies.local.tags[0].properties.map((p: { name: string }) => p.name)).toEqual([
      "headcount",
      "industry",
    ]);
    expect(body.ontologies.local.edges.map((edge: { name: string }) => edge.name)).toEqual([
      "employs",
      "works_at",
    ]);
    expect(body.ontologies.local.edges[0]).toEqual({ name: "employs", source: "Organization", target: "Person" });
    expect(body.ontologies.inherited_refs).toEqual([
      { layer: "platform", ontology_public_id: "ont-p", version: 1, family_public_id: null },
      { layer: "industry", ontology_public_id: "ont-i", version: 2, family_public_id: "fam-i" },
    ]);
    expect(JSON.stringify(body)).not.toContain('"id":');
    expect(calls.export[0]).toMatchObject({ orgId: 1, namespaceId: 2 });
    await app.close();
  });

  it("orders mixed-case ids by codepoint, not locale collation", async () => {
    // Uppercase sorts before lowercase in codepoint order; ICU localeCompare
    // and typical DB collations invert these pairs.
    const data = exportData({
      entities: [
        { entity: entity(1, "ent-a", { canonicalName: "alice" }), aliases: [] },
        { entity: entity(2, "ent-B", { canonicalName: "Bob" }), aliases: [] },
      ],
      relations: [
        { relation: relation(1, "rel-a", 1, 2), typeKey: null },
        { relation: relation(2, "rel-B", 2, 1), typeKey: null },
      ],
      facts: [fact(1, "fct-a"), fact(2, "fct-B")],
      events: [knowledgeEvent(1, "evt-a"), knowledgeEvent(2, "evt-B")],
      localTags: [
        {
          tag: { id: 10, ontologyId: 3, parentId: null, name: "apple", description: "", classKey: "Zebra" },
          properties: [
            { id: 1, classId: 10, name: "alpha", type: "string", required: false, enumValues: null },
            { id: 2, classId: 10, name: "Beta", type: "string", required: false, enumValues: null },
          ],
        },
        { tag: { id: 20, ontologyId: 3, parentId: null, name: "Banana", description: "", classKey: "apple" }, properties: [] },
      ],
      localEdges: [
        { id: 30, ontologyId: 3, name: "employs", subjectClassId: 20, objectClassId: 10 },
        { id: 31, ontologyId: 3, name: "Employs", subjectClassId: 10, objectClassId: 20 },
      ],
      inheritedRefs: [
        { layer: "industry", version: 1, ontologyPublicId: "ont-a", familyPublicId: null },
        { layer: "industry", version: 1, ontologyPublicId: "ont-B", familyPublicId: null },
      ],
    });
    const { app } = harness({ explore: { export: async () => data } });
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/export" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    const ids = (items: { public_id: string }[]) => items.map((item) => item.public_id);
    expect(ids(body.entities)).toEqual(["ent-B", "ent-a"]);
    expect(ids(body.relations)).toEqual(["rel-B", "rel-a"]);
    expect(ids(body.facts)).toEqual(["fct-B", "fct-a"]);
    expect(ids(body.events)).toEqual(["evt-B", "evt-a"]);
    expect(body.ontologies.local.tags.map((tag: { key: string }) => tag.key)).toEqual(["Zebra", "apple"]);
    expect(body.ontologies.local.tags[0].properties.map((p: { name: string }) => p.name)).toEqual(["Beta", "alpha"]);
    expect(body.ontologies.local.edges.map((edge: { name: string }) => edge.name)).toEqual(["Employs", "employs"]);
    expect(body.ontologies.inherited_refs.map((ref: { ontology_public_id: string }) => ref.ontology_public_id)).toEqual(["ont-B", "ont-a"]);
    await app.close();
  });

  it("exports CSV with the QuickImport header, escaping and attachment headers", async () => {
    const data = exportData({
      entities: [
        { entity: entity(1, "ent-a", { canonicalName: 'Alice "A" , Jr' }), aliases: [] },
        { entity: entity(2, "ent-b", { canonicalName: "Acme\nLtd", classId: 20, classKey: "organization", className: "Organization" }), aliases: [] },
      ],
      relations: [{ relation: relation(1, "rel-1", 1, 2), typeKey: "works_at" }],
    });
    const { app } = harness({ explore: { export: async () => data } });
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/export?format=csv" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(response.headers["content-disposition"]).toBe('attachment; filename="graph-g1.csv"');
    expect(response.body).toBe(
      'subject,subject_class,relation,object,object_class\n' +
        '"Alice ""A"" , Jr",Person,works_at,"Acme\nLtd",Organization\n',
    );
    await app.close();
  });

  it("rejects unknown formats and requires read auth", async () => {
    const { app } = harness();
    const invalid = await app.inject({ method: "GET", url: "/v3/graphs/g1/export?format=xml" });
    expect(invalid.statusCode).toBe(400);
    await app.close();

    const forbidden = harness({ authorizer: denied });
    const refused = await forbidden.app.inject({ method: "GET", url: "/v3/graphs/g1/export" });
    expect(refused.statusCode).toBe(403);
    await forbidden.app.close();

    const unauth = harness({ auth: unauthenticated });
    const anonymous = await unauth.app.inject({ method: "GET", url: "/v3/graphs/g1/export" });
    expect(anonymous.statusCode).toBe(401);
    await unauth.app.close();
  });
});

describe("export round-trip mapper", () => {
  it("maps every exported relation to a valid import item", async () => {
    const { app } = harness();
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/export" });
    const document = graphExportDocumentSchema.parse(response.json());
    const items = graphImportItemsFromExport(document);
    expect(items).toEqual([
      // relations are ordered by public_id: rel-a (Acme employs Alice) then rel-b.
      { subject: "Acme", subject_class: "Organization", relation: "employs", object: "Alice", object_class: "Person" },
      { subject: "Alice", subject_class: "Person", relation: "works_at", object: "Acme", object_class: "Organization" },
    ]);
    const classes = [
      { id: 10, ontologyId: 3, parentId: null, name: "Person", description: "" },
      { id: 20, ontologyId: 3, parentId: null, name: "Organization", description: "" },
    ];
    const relations = [
      { id: 30, ontologyId: 3, name: "works_at", subjectClassId: 10, objectClassId: 20 },
      { id: 31, ontologyId: 3, name: "employs", subjectClassId: 20, objectClassId: 10 },
    ];
    for (const item of items) {
      const result = validateGraphImportItem(item, classes, relations);
      expect(result.ok).toBe(true);
    }
    await app.close();
  });

  it("400s on a dangling entity reference", () => {
    let caught: unknown;
    try {
      graphImportItemsFromExport({
        entities: [{ public_id: "ent-a", name: "Alice", class: "Person" }],
        relations: [{ subject: "ent-a", object: "ent-gone", type: "works_at" }],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect(caught).toMatchObject({ code: "invalid_argument", status: 400 });
  });
});

describe("CSV projection", () => {
  it("escapes only when RFC4180 requires it and keeps relation order", () => {
    const document = graphExportDocumentSchema.parse({
      schema_version: 1,
      graph: { public_id: "g1", name: "g1", description: "" },
      ontologies: { local: { tags: [], edges: [] }, inherited_refs: [] },
      entities: [
        { public_id: "ent-a", class: "Person", class_key: "person", name: "Alice", properties: {}, visibility: "space", version: 1, aliases: [] },
        { public_id: "ent-b", class: "Organization", class_key: "organization", name: "Acme", properties: {}, visibility: "space", version: 1, aliases: [] },
      ],
      relations: [
        { public_id: "rel-a", type: "employs", type_key: null, subject: "ent-b", object: "ent-a", properties: {}, valid_from: "2026-01-01T00:00:00.000Z", valid_to: null, visibility: "space", version: 1 },
        { public_id: "rel-b", type: "works_at", type_key: "works_at", subject: "ent-a", object: "ent-b", properties: {}, valid_from: "2026-01-01T00:00:00.000Z", valid_to: null, visibility: "space", version: 1 },
      ],
      facts: [],
      events: [],
    });
    expect(graphExportCsv(document)).toBe(
      "subject,subject_class,relation,object,object_class\n" +
        "Acme,Organization,employs,Alice,Person\n" +
        "Alice,Person,works_at,Acme,Organization\n",
    );
  });
});

describe("exploration timeout mapping", () => {
  it("maps PG statement_timeout (57014) to query_timeout 504", async () => {
    const cancel = Object.assign(new Error("canceling statement due to statement timeout"), {
      code: "57014",
    });
    const db = {
      transaction: () => ({
        execute: async () => {
          throw cancel;
        },
      }),
    } as unknown as Db;
    const repo = new PostgresGraphQueryRepository(db, 50);
    const acl = {
      readFilter: {
        readableSql: () => ({}) as never,
        readableAnchorSql: () => ({}) as never,
      },
      caller: { orgId: 1, userId: 9, uinId: 0, employeeId: 0 },
    };
    await expect(
      repo.subgraph({
        ...acl,
        orgId: 1,
        namespaceId: 2,
        startIds: [1],
        depth: 1,
        direction: "both",
        edgeTypeId: null,
        tagIds: undefined,
        asOf: null,
        limit: 10,
      }),
    ).rejects.toMatchObject({ code: "query_timeout", status: 504, message: "graph query timed out" });
  });
});