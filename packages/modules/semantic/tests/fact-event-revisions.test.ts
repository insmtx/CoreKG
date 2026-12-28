import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { AppError, createServer, PostgresOutboxWriter, withTransaction, type Db } from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { Id } from "@corekg/shared";
import { EntityService } from "../src/application/entity-service.js";
import { EventService } from "../src/application/event-service.js";
import { FactService } from "../src/application/fact-service.js";
import { GraphConflictService } from "../src/application/graph-conflict-service.js";
import { GraphTemporalService } from "../src/application/graph-temporal-service.js";
import type {
  KnowledgeTransactions,
  KnowledgeWriteScope,
  PublishRecordInput,
} from "../src/application/knowledge-transactions.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import type { EntityRepository, FactRepository, OntologyPort } from "../src/application/ports.js";
import type { AppendRevisionInput } from "../src/application/entity-revision-store.js";
import type { RevisionRecord } from "../src/domain/revisions.js";
import type { Entity } from "../src/domain/entity.js";
import { normalizeEntityName } from "../src/domain/entity.js";
import type { Fact } from "../src/domain/fact.js";
import type { KnowledgeEvent } from "../src/domain/event.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import { PostgresEntityRevisionStore } from "../src/infrastructure/postgres-entity-revision.store.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresKnowledgeTransactions } from "../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { registerEventRoutes } from "../src/interfaces/event.routes.js";
import { registerFactRoutes } from "../src/interfaces/fact.routes.js";
import { registerRevisionRoutes } from "../src/interfaces/revision.routes.js";
import type { Authenticator, Authorizer, NamespaceDirectory } from "../src/interfaces/http.js";
import { fakeAuthority, spaceReader } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph } from "./support/fixtures.js";
import { fakeAliasMethods, fakeEntityTransactions, fakeEntityWriteMethods } from "./support/entity-repo.js";
import { fakeSnapshots } from "./support/snapshots.js";
import { seedRelation } from "./support/operation-seeds.js";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";
const T2 = "2026-03-01T00:00:00.000Z";

/** Separates two DB timestamps so recorded_as_of cognition assertions are stable. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

// --- In-memory fakes for the conflict state machine and route wiring ---

function factRow(overrides: Partial<Fact> = {}): Fact {
  return {
    id: 1,
    publicId: "fct1",
    orgId: 1,
    namespaceId: 2,
    subjectId: 1,
    subjectPublicId: "ent1",
    predicate: "description",
    effectiveOntologyVersionId: 100,
    propertyKey: "description",
    propertyId: 7,
    value: { type: "string", value: "v1" },
    validFrom: new Date(T0),
    validTo: null,
    recordedAt: new Date(T0),
    visibility: "space",
    status: "published",
    version: 1,
    confidence: null,
    ...overrides,
  };
}

/** Minimal append-only store fake: one fixed clock, supersede-on-append. */
class MemRevisionStore {
  readonly records: RevisionRecord[] = [];
  constructor(private readonly now: string = T1) {}

  async append(input: AppendRevisionInput): Promise<RevisionRecord> {
    const recordedAt = input.recordedAt ?? this.now;
    const siblings = this.records.filter(
      (r) => r.orgId === input.orgId && r.namespaceId === input.namespaceId
        && r.targetType === input.targetType && r.targetId === input.targetId,
    );
    for (const prior of siblings) {
      if (prior.supersededAt === null) prior.supersededAt = recordedAt;
    }
    const record: RevisionRecord = {
      id: this.records.length + 1,
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      targetType: input.targetType,
      targetId: input.targetId,
      version: siblings.reduce((max, r) => Math.max(max, r.version), 0) + 1,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
      value: input.value,
      changeKind: input.changeKind,
      actorId: input.actorId,
      eovId: input.eovId,
      reason: input.reason ?? "",
      recordedAt,
      supersededAt: null,
    };
    this.records.push(record);
    return record;
  }
}

function memFactRepo(initial: Fact[]): FactRepository {
  const facts = [...initial];
  return {
    async insert(input) {
      const fact = factRow({
        id: facts.length + 1,
        publicId: `fct${facts.length + 1}`,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subjectId: input.subjectId,
        predicate: input.predicate,
        value: input.value,
        validFrom: input.validFrom,
        validTo: input.validTo,
        status: input.status,
      });
      facts.push(fact);
      return fact;
    },
    async findByPublicId(orgId, publicId) {
      return facts.find((f) => f.orgId === orgId && f.publicId === publicId);
    },
    async findById(id) {
      return facts.find((f) => f.id === id);
    },
    async lockByPublicId(orgId, publicId) {
      return facts.find((f) => f.orgId === orgId && f.publicId === publicId);
    },
    async update(input) {
      const index = facts.findIndex((f) => f.id === input.id);
      if (index === -1) return undefined;
      const next = { ...facts[index]!, ...input, version: facts[index]!.version + 1 };
      facts[index] = next;
      return next;
    },
    async setStatus(input) {
      const index = facts.findIndex((f) => f.id === input.id);
      if (index === -1) return undefined;
      const next = { ...facts[index]!, status: input.status, version: facts[index]!.version + 1 };
      facts[index] = next;
      return next;
    },
    async list() {
      return { items: facts, nextCursor: null };
    },
    async listConflicts() {
      return [];
    },
    async listBySubject({ namespaceId, subjectId }) {
      return facts.filter((f) => f.namespaceId === namespaceId && f.subjectId === subjectId);
    },
    async listRevisions() {
      return { items: [], nextCursor: null };
    },
    async findOverlapConflict() {
      return undefined;
    },
    async delete() {
      return false;
    },
  };
}

function memKnowledge(facts: FactRepository): {
  transactions: KnowledgeTransactions;
  revisions: MemRevisionStore;
  published: EventEnvelope[];
  records: PublishRecordInput[];
} {
  const revisions = new MemRevisionStore();
  const published: EventEnvelope[] = [];
  const records: PublishRecordInput[] = [];
  const scope: KnowledgeWriteScope = {
    facts,
    events: {} as KnowledgeWriteScope["events"],
    revisions: { append: (input) => revisions.append(input) },
    publish: async (event) => {
      published.push(event);
      return true;
    },
    publishRecord: async (input) => {
      records.push(input);
    },
    snapshots: fakeSnapshots(),
    deleteEvidenceLinks: async () => undefined,
    now: async () => new Date(T1),
  };
  return { transactions: { run: async (fn) => fn(scope) }, revisions, published, records };
}

const ontologyFake: OntologyPort = {
  resolveClass: async () => ({ classId: 10, classKey: "person", eovId: 100 }),
  resolveRelationType: async () => undefined,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
  resolveFactProperty: async () => ({ propertyId: 7, propertyKey: "description", eovId: 100 }),
  boundEovId: async () => 100,
  effectiveView: async () => undefined,
};

const subject: Entity = {
  id: 1,
  publicId: "ent1",
  orgId: 1,
  namespaceId: 2,
  classId: 10,
  classKey: "person",
  className: "Person",
  canonicalName: "Alice",
  normalizedName: normalizeEntityName("Alice"),
  properties: {},
  visibility: "space",
  mergedInto: null,
  mergedIntoPublicId: null,
  version: 1,
  status: "published",
  confidence: null,
};

const entityRepoFake: EntityRepository = {
  findByNaturalKey: async () => undefined,
  findById: async (id) => (id === 1 ? subject : undefined),
  findByPublicId: async (_orgId, publicId) => (publicId === "ent1" ? subject : undefined),
  insert: async () => subject,
  update: async () => subject,
  list: async () => ({ items: [subject], nextCursor: null }),
  ...fakeAliasMethods(),
  ...fakeEntityWriteMethods(),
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
  createdAt: new Date(T0),
  updatedAt: new Date(T0),
};

const graphsFake = { findByPublicId: async () => graphRow } as never;

describe("conflict resolution state machine", () => {
  const pair = [
    factRow({ id: 1, publicId: "fct1", value: { type: "string", value: "a" } }),
    factRow({ id: 2, publicId: "fct2", value: { type: "string", value: "b" } }),
  ];

  function build(facts: Fact[]) {
    const repo = memFactRepo(facts);
    const mem = memKnowledge(repo);
    const service = new GraphConflictService(graphsFake, repo, {} as never, mem.transactions, fakeAuthority());
    return { service, mem };
  }

  it("keep_a deprecates the loser with a revision, record and event", async () => {
    const { service, mem } = build(pair);
    const result = await service.resolve({
      orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "keep_a", reason: "source wins", actorId: 9,
    });
    expect(result.applied).toBe(true);
    expect(result.facts.find((f) => f.publicId === "fct2")?.status).toBe("deprecated");
    expect(mem.revisions.records.filter((r) => r.targetId === 2)).toHaveLength(1);
    expect(mem.revisions.records.find((r) => r.targetId === 2)?.changeKind).toBe("deprecate");
    expect(mem.records.map((r) => r.action)).toEqual(["deprecate"]);
    expect(mem.published.map((e) => e.event_type)).toEqual(["fact.deprecated"]);
  });

  it("replaying the same resolved state is a no-op without duplicate writes", async () => {
    const { service, mem } = build(pair);
    const input = { orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "keep_a" as const, reason: "r", actorId: 9 };
    await service.resolve(input);
    const again = await service.resolve(input);
    expect(again.applied).toBe(false);
    expect(mem.revisions.records).toHaveLength(1);
    expect(mem.published).toHaveLength(1);
    expect(mem.records).toHaveLength(1);
  });

  it("a differing state rejects with 409 instead of overwriting", async () => {
    const { service, mem } = build([
      factRow({ id: 1, publicId: "fct1", status: "deprecated", value: { type: "string", value: "a" } }),
      factRow({ id: 2, publicId: "fct2", value: { type: "string", value: "b" } }),
    ]);
    await expect(
      service.resolve({ orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "keep_a", actorId: 9 }),
    ).rejects.toMatchObject({ code: "conflict_state", status: 409 });
    expect(mem.revisions.records).toHaveLength(0);
  });

  it("mark_review marks both conflicted and emits conflict_mark revisions", async () => {
    const { service, mem } = build(pair);
    const input = { orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "mark_review" as const, actorId: 9 };
    const result = await service.resolve(input);
    expect(result.facts.every((f) => f.status === "conflicted")).toBe(true);
    expect(mem.revisions.records.map((r) => r.changeKind)).toEqual(["conflict_mark", "conflict_mark"]);
    expect(mem.published.map((e) => e.event_type)).toEqual(["fact.updated", "fact.updated"]);
    const again = await service.resolve(input);
    expect(again.applied).toBe(false);
    expect(mem.revisions.records).toHaveLength(2);
  });

  it("deprecate_both deprecates each side once", async () => {
    const { service, mem } = build(pair);
    const input = { orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "deprecate_both" as const, actorId: 9 };
    await service.resolve(input);
    const again = await service.resolve(input);
    expect(again.applied).toBe(false);
    expect(mem.published.map((e) => e.event_type)).toEqual(["fact.deprecated", "fact.deprecated"]);
    expect(mem.records).toHaveLength(2);
  });

  it("rejects pairs that are not real conflicts with 409 not_a_conflict", async () => {
    const cases: Array<[string, Fact[]]> = [
      ["different predicate", [pair[0]!, factRow({ id: 2, publicId: "fct2", predicate: "other", value: { type: "string", value: "b" } })]],
      ["different subject", [pair[0]!, factRow({ id: 2, publicId: "fct2", subjectId: 99, value: { type: "string", value: "b" } })]],
      ["sequential validity", [
        factRow({ id: 1, publicId: "fct1", value: { type: "string", value: "a" }, validTo: new Date(T1) }),
        factRow({ id: 2, publicId: "fct2", value: { type: "string", value: "b" }, validFrom: new Date(T1) }),
      ]],
      ["identical values", [pair[0]!, factRow({ id: 2, publicId: "fct2", value: { type: "string", value: "a" } })]],
      ["a proposed draft", [factRow({ id: 1, publicId: "fct1", status: "proposed", value: { type: "string", value: "a" } }), pair[1]!]],
      ["a reviewing draft", [pair[0]!, factRow({ id: 2, publicId: "fct2", status: "reviewing", value: { type: "string", value: "b" } })]],
    ];
    for (const [name, facts] of cases) {
      const { service, mem } = build(facts);
      await expect(
        service.resolve({ orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "keep_a", actorId: 9 }),
        name,
      ).rejects.toMatchObject({ code: "not_a_conflict", status: 409 });
      expect(mem.revisions.records, name).toHaveLength(0);
      expect(mem.published, name).toHaveLength(0);
    }
  });

  it("keep_b with a deprecated winner rejects; the published winner stays resolvable", async () => {
    const { service } = build([
      factRow({ id: 1, publicId: "fct1", value: { type: "string", value: "a" } }),
      factRow({ id: 2, publicId: "fct2", status: "deprecated", value: { type: "string", value: "b" } }),
    ]);
    await expect(
      service.resolve({ orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "keep_b", actorId: 9 }),
    ).rejects.toMatchObject({ code: "conflict_state", status: 409 });
  });
});

// --- HTTP wiring (stub services; logic is covered above and on real PG) ---

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = { authenticate: async () => undefined, principalOf: () => caller };
const namespaceDirectory: NamespaceDirectory = { resolve: async (_orgId, ids) => ids.map(() => 2) };
const allowed: Authorizer = { require: async () => undefined };

function server() {
  return createServer({ service: "semantic-test", host: "127.0.0.1", port: 0, env: "test", logLevel: "silent" });
}

function factRouteDeps(facts: unknown) {
  return {
    facts: facts as FactService,
    entities: new EntityService(entityRepoFake, ontologyFake, fakeAuthority(), fakeEntityTransactions(entityRepoFake)),
    authenticator,
    authorizer: allowed,
    authority: fakeAuthority(),
    namespaceDirectory,
  };
}

describe("fact/event revision routes", () => {
  it("PATCH forwards the optimistic version and returns the new version", async () => {
    const app = server();
    const calls: Array<Record<string, unknown>> = [];
    const facts = {
      update: async (input: Record<string, unknown>) => {
        calls.push(input);
        return factRow({ version: 2, value: { type: "string", value: "v2" } });
      },
    };
    registerFactRoutes(app, factRouteDeps(facts));
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/facts/fct1",
      payload: { namespace_id: "sp-public", version: 1, value: { type: "string", value: "v2" }, reason: "fix" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().version).toBe(2);
    expect(calls[0]).toMatchObject({ orgId: 1, namespaceId: 2, publicId: "fct1", version: 1, updatedBy: 9, reason: "fix" });
    await app.close();
  });

  it("PATCH without version is rejected", async () => {
    const app = server();
    registerFactRoutes(app, factRouteDeps({}));
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/facts/fct1",
      payload: { namespace_id: "sp-public", value: { type: "string", value: "v2" } },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("a stale version surfaces 409 version_conflict", async () => {
    const app = server();
    const facts = {
      update: async () => {
        throw new AppError("version_conflict", 409, "fact was modified");
      },
    };
    registerFactRoutes(app, factRouteDeps(facts));
    const response = await app.inject({
      method: "PATCH",
      url: "/v3/facts/fct1",
      payload: { namespace_id: "sp-public", version: 1, value: { type: "string", value: "v2" } },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("version_conflict");
    await app.close();
  });

  it("revisions expose changed_by public id and reason, never internal ids", async () => {
    const app = server();
    const facts = {
      revisions: async () => [
        {
          factPublicId: "fct1",
          subjectPublicId: "ent1",
          predicate: "description",
          value: { type: "string", value: "v1" },
          validFrom: new Date(T0),
          validTo: null,
          version: 1,
          changeKind: "publish",
          actorPublicId: "usr9",
          reason: "initial",
          recordedAt: new Date(T0),
          supersededAt: new Date(T1),
        },
      ],
    };
    registerFactRoutes(app, factRouteDeps(facts));
    const response = await app.inject({ method: "GET", url: "/v3/facts/fct1/revisions?namespace_id=sp-public" });
    expect(response.statusCode).toBe(200);
    const item = response.json().items[0];
    expect(item).toMatchObject({
      public_id: "fct1",
      version: 1,
      change_kind: "publish",
      changed_by: "usr9",
      reason: "initial",
      superseded_at: T1,
    });
    expect(JSON.stringify(item)).not.toContain("actorId");
    await app.close();
  });

  it("deprecate requires a reason and forwards the public id", async () => {
    const app = server();
    const calls: Array<Record<string, unknown>> = [];
    const events = {
      deprecate: async (input: Record<string, unknown>) => {
        calls.push(input);
        return {
          id: 1, publicId: "evt1", orgId: 1, namespaceId: 2, eventType: "meeting", subjectId: 1,
          subjectPublicId: "ent1", effectiveOntologyVersionId: 100, occurredAt: new Date(T0),
          recordedAt: new Date(T0), properties: {}, confidence: null, visibility: "space",
          status: "deprecated", version: 2,
        } satisfies KnowledgeEvent;
      },
    };
    registerEventRoutes(app, {
      events: events as unknown as EventService,
      entities: new EntityService(entityRepoFake, ontologyFake, fakeAuthority(), fakeEntityTransactions(entityRepoFake)),
      authenticator,
      authorizer: allowed,
      authority: fakeAuthority(),
      namespaceDirectory,
    });
    const missing = await app.inject({ method: "POST", url: "/v3/events/evt1/deprecate", payload: { namespace_id: "sp-public" } });
    expect(missing.statusCode).toBe(400);
    const response = await app.inject({
      method: "POST",
      url: "/v3/events/evt1/deprecate",
      payload: { namespace_id: "sp-public", reason: "wrong date", version: 1 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe("deprecated");
    expect(calls[0]).toMatchObject({ publicId: "evt1", reason: "wrong date", version: 1, updatedBy: 9 });
    await app.close();
  });

  it("list parses include_deprecated / revisions / recorded_as_of flags", async () => {
    const app = server();
    const calls: Array<Record<string, unknown>> = [];
    const facts = {
      list: async (_ctx: unknown, input: Record<string, unknown>) => {
        calls.push({ route: "list", ...input });
        return { items: [], nextCursor: null };
      },
      listRevisions: async (_ctx: unknown, input: Record<string, unknown>) => {
        calls.push({ route: "revisions", ...input });
        return { items: [], nextCursor: null };
      },
    };
    registerFactRoutes(app, factRouteDeps(facts));
    await app.inject({ method: "GET", url: "/v3/facts?namespace_id=sp-public&include_deprecated=true" });
    expect(calls[0]).toMatchObject({ route: "list", includeDeprecated: true });
    await app.inject({ method: "GET", url: `/v3/facts?namespace_id=sp-public&revisions=true&recorded_as_of=${T1}&as_of=${T0}` });
    expect(calls[1]).toMatchObject({ route: "revisions", history: true, recordedAsOf: new Date(T1), asOf: new Date(T0) });
    await app.close();
  });

  it("conflict resolve validates the body and forwards public ids", async () => {
    const app = server();
    const calls: Array<Record<string, unknown>> = [];
    const conflicts = {
      resolve: async (input: Record<string, unknown>) => {
        calls.push(input);
        return { action: "keep_a", applied: true, facts: [{ publicId: "fct2", status: "deprecated", version: 2 }] };
      },
    };
    registerRevisionRoutes(app, {
      graphs: { get: async () => graphRow } as never,
      temporal: {} as never,
      conflicts: conflicts as unknown as GraphConflictService,
      authenticator,
      authorizer: allowed,
      authority: fakeAuthority(),
    });
    const invalid = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/conflicts/resolve",
      payload: { fact_a: "fct1", fact_b: "fct2", action: "delete_both" },
    });
    expect(invalid.statusCode).toBe(400);
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/conflicts/resolve",
      payload: { fact_a: "fct1", fact_b: "fct2", action: "keep_a", reason: "trusted source" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ action: "keep_a", applied: true });
    expect(calls[0]).toMatchObject({ orgId: 1, namespaceId: 2, factA: "fct1", factB: "fct2", action: "keep_a", actorId: 9 });
    await app.close();
  });
});

// --- Real PostgreSQL: revisions, dual-time queries, timeline, conflicts ---

function pgServices(db: Db, authority: GraphReadContextAuthority) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entityRepository = new PostgresEntityRepository(db);
  const factRepository = new PostgresFactRepository(db);
  const eventRepository = new PostgresEventRepository(db);
  const queryRepository = new PostgresGraphQueryRepository(db);
  const graphRepository = new PostgresGraphRepository(db);
  const transactions = new PostgresKnowledgeTransactions(db, new PostgresOutboxWriter());
  return {
    ontology,
    entityRepository,
    factRepository,
    eventRepository,
    queryRepository,
    graphRepository,
    transactions,
    entities: new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db)),
    facts: new FactService(factRepository, entityRepository, ontology, authority, transactions, queryRepository),
    events: new EventService(eventRepository, entityRepository, ontology, authority, transactions, queryRepository),
    temporal: new GraphTemporalService(graphRepository, queryRepository, factRepository, eventRepository, entityRepository, authority),
    conflicts: new GraphConflictService(graphRepository, factRepository, queryRepository, transactions, authority),
  };
}

async function publishedFact(
  db: Db,
  services: ReturnType<typeof pgServices>,
  f: { orgId: Id; namespaceId: Id; userId: Id },
  subjectId: Id,
  value: string,
  validFrom: string,
  validTo: string | null,
): Promise<Fact> {
  const fact = await services.facts.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    subjectId,
    predicate: "description",
    value: { type: "string", value },
    validFrom: new Date(validFrom),
    validTo: validTo === null ? null : new Date(validTo),
    createdBy: f.userId,
  });
  await sql`update facts set status = 'published' where id = ${fact.id}`.execute(db);
  return { ...fact, status: "published" };
}

describeDb("fact/event revisions (real PG)", () => {
  const getDb = useTestDb();

  async function setup() {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const services = pgServices(db, authority);
    const alice = await services.entities.create({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      class: "Person",
      name: "Alice",
      properties: { name: "Alice" },
      createdBy: f.userId,
      status: "published",
    });
    return { db, f, ctx, authority, services, alice };
  }

  it("appendRevision supersedes atomically with monotonic versions and idempotent replay", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority } = await spaceReader(db, f);
    const services = pgServices(db, authority);
    const alice = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: f.userId, status: "published",
    });
    // A bare fact row without revisions: the store owns the revision history.
    const inserted = await sql<{ id: string }>`
      insert into facts (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, valid_from, created_by, status)
      values ('revstore0001', ${f.orgId}, ${f.namespaceId}, ${alice.id}, 'description', 'string', 'v1', ${new Date(T0)}, ${f.userId}, 'published')
      returning id
    `.execute(db);
    const targetId = Number(inserted.rows[0]!.id);
    const store = new PostgresEntityRevisionStore(db);
    const base = {
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "fact" as const, targetId,
      effectiveFrom: T0, effectiveTo: null, value: { type: "string", value: "v1" },
      changeKind: "publish" as const, actorId: f.userId, eovId: null, reason: "",
    };
    const first = await withTransaction(db, (trx) => store.appendRevision(trx, { ...base, recordedAt: T0, idempotencyKey: "k1" }));
    expect(first.version).toBe(1);
    expect(first.eovId).toBeNull();
    const replay = await withTransaction(db, (trx) => store.appendRevision(trx, { ...base, recordedAt: T0, idempotencyKey: "k1" }));
    expect(replay.id).toBe(first.id);
    const second = await withTransaction(db, (trx) =>
      store.appendRevision(trx, { ...base, recordedAt: T1, changeKind: "update", value: "v2", idempotencyKey: "k2" }),
    );
    expect(second.version).toBe(2);
    const current = await store.current({ orgId: f.orgId, targetId, kind: "fact", at: T0 });
    expect(current.map((r) => r.version)).toEqual([2]);
    const past = await store.asOf({ orgId: f.orgId, targetId, kind: "fact", asOf: T0, recordedAsOf: first.recordedAt });
    expect(past.map((r) => r.version)).toEqual([1]);
    // kind separates fact/event revisions even with the same target id.
    expect(await store.asOf({ orgId: f.orgId, targetId, kind: "event" })).toEqual([]);
  });

  it("the EXCLUDE constraint rejects overlapping recorded intervals", async () => {
    const { db, f, services, alice } = await setup();
    const fact = await publishedFact(db, services, f, alice.id, "v1", T0, null);
    await expect(
      sql`
        insert into fact_revisions (
          fact_id, version, org_id, namespace_id, subject_id, predicate,
          object_type, object_value, value, valid_from, recorded_at, change_kind
        ) values (
          ${fact.id}, 99, ${f.orgId}, ${f.namespaceId}, ${alice.id}, 'description',
          'string', 'x', '{"type":"string","value":"x"}'::jsonb, ${new Date(T0)},
          ${new Date(T0)}, 'update'
        )
      `.execute(db),
    ).rejects.toThrow();
  });

  it("create writes the initial revision atomically; PATCH appends v2 with one shared timestamp", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const fact = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "v1" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    const initial = await sql<{ version: number; change_kind: string; superseded_at: Date | null }>`
      select version, change_kind, superseded_at from fact_revisions where fact_id = ${fact.id}
    `.execute(db);
    expect(initial.rows).toHaveLength(1);
    expect(initial.rows[0]).toMatchObject({ version: 1, change_kind: "publish", superseded_at: null });

    await tick();
    const updated = await services.facts.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      version: 1, value: { type: "string", value: "v2" }, reason: "correction", updatedBy: f.userId,
    });
    expect(updated.version).toBe(2);
    expect(updated.value).toEqual({ type: "string", value: "v2" });
    const revisions = await sql<{ version: number; recorded_at: Date; superseded_at: Date | null; change_kind: string; reason: string }>`
      select version, recorded_at, superseded_at, change_kind, reason
      from fact_revisions where fact_id = ${fact.id} order by version
    `.execute(db);
    expect(revisions.rows.map((r) => r.version)).toEqual([1, 2]);
    expect(revisions.rows[0]!.superseded_at).toEqual(revisions.rows[1]!.recorded_at);
    expect(revisions.rows[1]!.change_kind).toBe("update");
    expect(revisions.rows[1]!.reason).toBe("correction");
    const record = await sql<{ action: string; version: number }>`
      select action, version from publish_records where target_type = 'fact' and target_id = ${fact.id}
    `.execute(db);
    expect(record.rows).toEqual([{ action: "update", version: 2 }]);
    const outbox = await sql<{ event_type: string; payload: Record<string, unknown> }>`
      select event_type, payload from outbox_events
      where aggregate_type = 'fact' and aggregate_id = ${String(fact.id)}
      order by id
    `.execute(db);
    // Creation emits fact.proposed in the same transaction; the PATCH emits .updated.
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["fact.proposed", "fact.updated"]);
    expect(outbox.rows[0]!.payload).toMatchObject({ fact_id: String(fact.id) });
    expect(outbox.rows[1]!.payload).toMatchObject({ fact_id: String(fact.id), version: 2, change_kind: "update" });

    // Old cognition stays queryable via recorded_as_of.
    const past = await services.facts.revisions(ctx, fact.publicId, {
      recordedAsOf: revisions.rows[0]!.recorded_at,
    });
    expect(past.map((r) => r.version)).toEqual([1]);
    expect(past[0]!.value).toEqual({ type: "string", value: "v1" });
    expect(past[0]!.actorPublicId).not.toBeNull();
  });

  it("PATCH with a stale version is 409 and concurrent PATCHes serialize", async () => {
    const { db, f, services, alice } = await setup();
    const fact = await publishedFact(db, services, f, alice.id, "v1", T0, null);
    await expect(
      services.facts.update({
        orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
        version: 99, value: { type: "string", value: "x" }, updatedBy: f.userId,
      }),
    ).rejects.toMatchObject({ code: "version_conflict", status: 409 });

    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const first = withTransaction(db, async (trx) => {
      await sql`select id from facts where id = ${fact.id} for update`.execute(trx);
      locked();
      await held;
    });
    await isLocked;
    const second = services.facts.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      version: 1, value: { type: "string", value: "v2" }, updatedBy: f.userId,
    });
    release();
    await first;
    // The row lock serialized the writes; version 1 is still current, so this succeeds.
    await expect(second).resolves.toMatchObject({ version: 2 });
    const stale = services.facts.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      version: 1, value: { type: "string", value: "v3" }, updatedBy: f.userId,
    });
    await expect(stale).rejects.toMatchObject({ code: "version_conflict", status: 409 });
  });

  it("PATCH introducing an overlap conflict is 409 without overwriting", async () => {
    const { db, f, services, alice } = await setup();
    await publishedFact(db, services, f, alice.id, "other", T0, T2);
    const fact = await publishedFact(db, services, f, alice.id, "v1", T2, null);
    await expect(
      services.facts.update({
        orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
        version: 1, validFrom: new Date(T1), value: { type: "string", value: "v1" }, updatedBy: f.userId,
      }),
    ).rejects.toMatchObject({ status: 409 });
    const unchanged = await services.factRepository.findByPublicId(f.orgId, fact.publicId);
    expect(unchanged?.validFrom).toEqual(new Date(T2));
    expect(unchanged?.version).toBe(1);
  });

  it("deprecate appends a revision, bumps version and emits fact.deprecated once", async () => {
    const { db, f, services, alice } = await setup();
    const fact = await publishedFact(db, services, f, alice.id, "v1", T0, null);
    const deprecated = await services.facts.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      reason: "retracted", updatedBy: f.userId,
    });
    expect(deprecated.status).toBe("deprecated");
    expect(deprecated.version).toBe(2);
    const again = await services.facts.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      reason: "retracted", updatedBy: f.userId,
    });
    expect(again.version).toBe(2);
    const outbox = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events where event_type = 'fact.deprecated'
        and aggregate_id = ${String(fact.id)}
    `.execute(db);
    expect(Number(outbox.rows[0]!.n)).toBe(1);
    const revisions = await sql<{ change_kind: string }>`
      select change_kind from fact_revisions where fact_id = ${fact.id} order by version
    `.execute(db);
    expect(revisions.rows.map((r) => r.change_kind)).toEqual(["publish", "deprecate"]);
  });

  it("events: initial revision, PATCH properties, as_of = occurred_at <= t", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const event = await services.events.create({
      orgId: f.orgId, namespaceId: f.namespaceId, eventType: "meeting", subjectId: alice.id,
      occurredAt: new Date(T1), properties: { place: "old" }, createdBy: f.userId,
    });
    await sql`update events set status = 'published' where id = ${event.id}`.execute(db);
    await tick();
    const updated = await services.events.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: event.publicId,
      version: 1, properties: { place: "new" }, reason: "fix", updatedBy: f.userId,
    });
    expect(updated.version).toBe(2);
    const outbox = await sql<{ event_type: string; payload: Record<string, unknown> }>`
      select event_type, payload from outbox_events
      where aggregate_type = 'event' and aggregate_id = ${String(event.id)}
      order by id
    `.execute(db);
    // Creation emits event.created in the same transaction; the PATCH emits .updated.
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["event.created", "event.updated"]);
    expect(outbox.rows[0]!.payload).toMatchObject({ event_id: String(event.id) });
    // as_of before occurrence hides the event; at/after shows it.
    const before = await services.events.list(ctx, { subjectId: alice.id, asOf: new Date(T0) });
    expect(before.items).toHaveLength(0);
    const at = await services.events.list(ctx, { subjectId: alice.id, asOf: new Date(T1) });
    expect(at.items).toHaveLength(1);
    const past = await services.events.revisions(ctx, event.publicId, {});
    expect(past.map((r) => r.version)).toEqual([1, 2]);
  });

  it("dual-axis list: as_of only, recorded_as_of only, and their intersection", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const fact = await publishedFact(db, services, f, alice.id, "v1", T0, T2);
    await tick();
    const updated = await services.facts.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      version: 1, value: { type: "string", value: "v2" }, validFrom: new Date(T1), validTo: new Date(T2),
      updatedBy: f.userId,
    });
    const v1RecordedAt = (await sql<{ recorded_at: Date }>`
      select recorded_at from fact_revisions where fact_id = ${fact.id} and version = 1
    `.execute(db)).rows[0]!.recorded_at;

    // Current cognition: only v2.
    const current = await services.facts.list(ctx, { subjectId: alice.id });
    expect(current.items.map((x) => x.value)).toEqual([{ type: "string", value: "v2" }]);
    // as_of only on current rows: T0 is outside v2's [T1,T2).
    expect((await services.facts.list(ctx, { subjectId: alice.id, asOf: new Date(T0) })).items).toHaveLength(0);
    // recorded_as_of only: the old cognition still believed v1 effective [T0,T2).
    const past = await services.facts.listRevisions(ctx, {
      subjectId: alice.id, recordedAsOf: v1RecordedAt, history: false, includeDeprecated: false,
    });
    expect(past.items.map((r) => r.version)).toEqual([1]);
    // Intersection: at T0 cognition, reality at T1 was still covered by v1.
    const intersect = await services.facts.listRevisions(ctx, {
      subjectId: alice.id, asOf: new Date(T1), recordedAsOf: v1RecordedAt, history: false, includeDeprecated: false,
    });
    expect(intersect.items.map((r) => r.version)).toEqual([1]);
    // At T0 cognition the system did not yet know any version effective at T2.
    expect(
      (await services.facts.listRevisions(ctx, {
        subjectId: alice.id, asOf: new Date(T2), recordedAsOf: v1RecordedAt, history: false, includeDeprecated: false,
      })).items,
    ).toHaveLength(0);
    // revisions=true returns the full history.
    const history = await services.facts.listRevisions(ctx, { subjectId: alice.id, history: true, includeDeprecated: false });
    expect(history.items.map((r) => r.version).sort()).toEqual([1, 2]);
    expect(updated.version).toBe(2);
    // include_deprecated surfaces deprecated current rows.
    await services.facts.deprecate({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId, reason: "r", updatedBy: f.userId });
    expect((await services.facts.list(ctx, { subjectId: alice.id })).items).toHaveLength(0);
    expect((await services.facts.list(ctx, { subjectId: alice.id, includeDeprecated: true })).items).toHaveLength(1);
  });

  it("node detail and timeline carry facts/events/aliases with dual-time filters", async () => {
    const { db, f, ctx, services, alice } = await setup();
    await publishedFact(db, services, f, alice.id, "v1", T0, null);
    const event = await services.events.create({
      orgId: f.orgId, namespaceId: f.namespaceId, eventType: "meeting", subjectId: alice.id,
      occurredAt: new Date(T1), createdBy: f.userId,
    });
    await sql`update events set status = 'published' where id = ${event.id}`.execute(db);
    await services.entities.addAlias({ orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, alias: "Al" });

    const detail = await services.temporal.nodeDetail(ctx, f.graphPublicId, alice.publicId, {});
    expect(detail.facts).toHaveLength(1);
    expect(detail.events).toHaveLength(1);
    expect(detail.aliases.map((a) => a.alias)).toContain("Al");
    // as_of before the event occurred hides it; the fact stays (valid from T0).
    const past = await services.temporal.nodeDetail(ctx, f.graphPublicId, alice.publicId, { asOf: new Date(T0) });
    expect(past.facts).toHaveLength(1);
    expect(past.events).toHaveLength(0);

    const timeline = await services.temporal.timeline(ctx, f.graphPublicId, alice.publicId, {});
    expect(timeline.facts).toHaveLength(1);
    expect(timeline.events).toHaveLength(1);
    expect(timeline.outgoing).toEqual([]);
    expect(timeline.incoming).toEqual([]);
  });

  it("conflict center lists pairs with processing records; resolve is state-idempotent", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const a = await publishedFact(db, services, f, alice.id, "a", T0, null);
    const b = await publishedFact(db, services, f, alice.id, "b", T1, null);
    const center = await services.conflicts.center(ctx, f.graphPublicId, {});
    expect(center.factPairs).toHaveLength(1);
    expect(center.factPairs[0]!.existing.publicId).toBe(a.publicId);
    expect(center.factPairs[0]!.conflicting.publicId).toBe(b.publicId);

    const resolved = await services.conflicts.resolve({
      orgId: f.orgId, namespaceId: f.namespaceId, factA: a.publicId, factB: b.publicId,
      action: "keep_a", reason: "trusted", actorId: f.userId,
    });
    expect(resolved.applied).toBe(true);
    const after = await services.conflicts.center(ctx, f.graphPublicId, {});
    expect(after.factPairs).toHaveLength(0);
    const records = await sql<{ action: string; reason: string }>`
      select action, reason from publish_records where target_type = 'fact' and target_id = ${b.id}
    `.execute(db);
    expect(records.rows).toEqual([{ action: "deprecate", reason: "trusted" }]);
    const replay = await services.conflicts.resolve({
      orgId: f.orgId, namespaceId: f.namespaceId, factA: a.publicId, factB: b.publicId,
      action: "keep_a", reason: "trusted", actorId: f.userId,
    });
    expect(replay.applied).toBe(false);
    const outbox = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events where event_type = 'fact.deprecated' and aggregate_id = ${String(b.id)}
    `.execute(db);
    expect(Number(outbox.rows[0]!.n)).toBe(1);
  });

  it("detail and revisions fail closed on unreadable facts", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const fact = await publishedFact(db, services, f, alice.id, "v1", T0, null);
    const otherOrgCtx = await fakeAuthority().issue({
      caller: { orgId: 999, userId: 9, uinId: 0, employeeId: 0 },
      namespaceId: f.namespaceId,
      resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
    });
    // A context minted by a foreign authority fails closed at verify (403).
    await expect(services.facts.get(otherOrgCtx, fact.publicId)).rejects.toMatchObject({ status: 403 });
    await expect(services.facts.revisions(otherOrgCtx, fact.publicId, {})).rejects.toMatchObject({ status: 403 });
    const detail = await services.facts.get(ctx, fact.publicId);
    expect(detail.sourceCandidates).toEqual([]);
    expect(detail.fact.publicId).toBe(fact.publicId);
  });

  it("time-typed revision values serialize as ISO on every read path", async () => {
    const { db, f, ctx, authority, services, alice } = await setup();
    const born = "2026-01-15T08:30:00.000Z";
    const corrected = "2026-02-20T18:45:00.000Z";
    // Seed a published time fact directly: jsonb stores the value as an ISO
    // string, which is exactly the round-trip the read paths must survive.
    const inserted = await sql<{ id: string }>`
      insert into facts (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, valid_from, created_by, status)
      values ('timefact0001', ${f.orgId}, ${f.namespaceId}, ${alice.id}, 'birthday', 'time', ${born}, ${new Date(T0)}, ${f.userId}, 'published')
      returning id
    `.execute(db);
    const factId = Number(inserted.rows[0]!.id);
    await sql`
      insert into fact_values (fact_id, value_type, time_value) values (${factId}, 'time', ${new Date(born)})
    `.execute(db);
    const store = new PostgresEntityRevisionStore(db);
    const base = {
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "fact" as const, targetId: factId,
      effectiveFrom: T0, effectiveTo: null, actorId: f.userId, eovId: null, reason: "",
    };
    await withTransaction(db, (trx) =>
      store.appendRevision(trx, { ...base, changeKind: "publish", value: { type: "time", value: new Date(born) }, recordedAt: T0 }),
    );
    await withTransaction(db, (trx) =>
      store.appendRevision(trx, { ...base, changeKind: "update", value: { type: "time", value: new Date(corrected) }, recordedAt: T1, reason: "fix" }),
    );

    // jsonb stores time values as ISO strings; hydration restores Dates.
    const revisions = await services.facts.revisions(ctx, "timefact0001", {});
    expect(revisions.map((r) => r.value)).toEqual([
      { type: "time", value: new Date(born) },
      { type: "time", value: new Date(corrected) },
    ]);
    const past = await services.facts.revisions(ctx, "timefact0001", { recordedAsOf: new Date(T0) });
    expect(past.map((r) => r.value)).toEqual([{ type: "time", value: new Date(born) }]);

    // Node detail and timeline share the same hydration.
    const detail = await services.temporal.nodeDetail(ctx, f.graphPublicId, alice.publicId, {});
    expect(detail.facts.map((r) => r.value)).toEqual([{ type: "time", value: new Date(corrected) }]);
    const timeline = await services.temporal.timeline(ctx, f.graphPublicId, alice.publicId, {});
    expect(timeline.facts.map((r) => r.value)).toEqual([{ type: "time", value: new Date(corrected) }]);

    // The HTTP revisions route used to 500 on string time values.
    const app = server();
    registerFactRoutes(app, {
      facts: services.facts,
      entities: services.entities,
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => ({ orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0, kind: "user" as const }),
      },
      authorizer: allowed,
      authority,
      namespaceDirectory: { resolve: async (_orgId, ids) => ids.map(() => f.namespaceId) },
    });
    const response = await app.inject({
      method: "GET",
      url: `/v3/facts/timefact0001/revisions?namespace_id=${f.namespacePublicId}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items.map((item: { value: unknown }) => item.value)).toEqual([
      { type: "time", value: born },
      { type: "time", value: corrected },
    ]);
    await app.close();
  });

  it("resolve rejects non-conflict pairs on real rows without writing", async () => {
    const { db, f, services, alice } = await setup();
    const a = await publishedFact(db, services, f, alice.id, "same", T0, null);
    const b = await publishedFact(db, services, f, alice.id, "same", T1, null);
    await expect(
      services.conflicts.resolve({
        orgId: f.orgId, namespaceId: f.namespaceId, factA: a.publicId, factB: b.publicId,
        action: "keep_a", actorId: f.userId,
      }),
    ).rejects.toMatchObject({ code: "not_a_conflict", status: 409 });
    const c = await publishedFact(db, services, f, alice.id, "x", T0, T1);
    const d = await publishedFact(db, services, f, alice.id, "y", T1, null);
    await expect(
      services.conflicts.resolve({
        orgId: f.orgId, namespaceId: f.namespaceId, factA: c.publicId, factB: d.publicId,
        action: "keep_a", actorId: f.userId,
      }),
    ).rejects.toMatchObject({ code: "not_a_conflict", status: 409 });
    const records = await sql<{ n: string }>`
      select count(*)::text as n from publish_records
      where target_type = 'fact' and target_id = any(${[a.id, b.id, c.id, d.id]}::bigint[])
    `.execute(db);
    expect(Number(records.rows[0]!.n)).toBe(0);
  });

  it("recorded_as_of reports the historical status, not today's row status", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const fact = await publishedFact(db, services, f, alice.id, "v1", T0, null);
    const v1RecordedAt = (await sql<{ recorded_at: Date }>`
      select recorded_at from fact_revisions where fact_id = ${fact.id} and version = 1
    `.execute(db)).rows[0]!.recorded_at;
    await tick();
    await services.facts.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      reason: "retracted", updatedBy: f.userId,
    });

    // Single-object history at the old cognition: v1 was published then.
    const past = await services.facts.revisions(ctx, fact.publicId, { recordedAsOf: v1RecordedAt });
    expect(past.map((r) => [r.version, r.status])).toEqual([[1, "published"]]);
    // Without recorded_as_of every row reports the current parent status.
    const current = await services.facts.revisions(ctx, fact.publicId, {});
    expect(current.map((r) => r.status)).toEqual(["deprecated", "deprecated"]);

    // Collection filters use the derived historical status too.
    const pastCollection = await services.facts.listRevisions(ctx, {
      subjectId: alice.id, recordedAsOf: v1RecordedAt, history: false, includeDeprecated: false,
    });
    expect(pastCollection.items.map((r) => [r.version, r.status])).toEqual([[1, "published"]]);
    expect(
      (await services.facts.listRevisions(ctx, { subjectId: alice.id, history: false, includeDeprecated: false })).items,
    ).toHaveLength(0);
    // Both-axis boundary: validity still applies at the old cognition.
    expect(
      (await services.facts.listRevisions(ctx, {
        subjectId: alice.id, asOf: new Date(T0), recordedAsOf: v1RecordedAt, history: false, includeDeprecated: false,
      })).items.map((r) => r.version),
    ).toEqual([1]);
    expect(
      (await services.facts.listRevisions(ctx, {
        subjectId: alice.id, asOf: new Date("2025-12-31T23:59:59.999Z"), recordedAsOf: v1RecordedAt,
        history: false, includeDeprecated: false,
      })).items,
    ).toHaveLength(0);

    // Node detail and timeline honor the same cognition.
    const detail = await services.temporal.nodeDetail(ctx, f.graphPublicId, alice.publicId, { recordedAsOf: v1RecordedAt });
    expect(detail.facts.map((r) => r.status)).toEqual(["published"]);
    const timeline = await services.temporal.timeline(ctx, f.graphPublicId, alice.publicId, { recordedAsOf: v1RecordedAt });
    expect(timeline.facts.map((r) => r.status)).toEqual(["published"]);
    expect((await services.temporal.nodeDetail(ctx, f.graphPublicId, alice.publicId, {})).facts).toHaveLength(0);
  });

  it("conflict_mark revisions read as published at the pre-conflict cognition", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const a = await publishedFact(db, services, f, alice.id, "a", T0, null);
    const b = await publishedFact(db, services, f, alice.id, "b", T1, null);
    const before = (await sql<{ recorded_at: Date }>`
      select recorded_at from fact_revisions where fact_id = ${b.id} and version = 1
    `.execute(db)).rows[0]!.recorded_at;
    await tick();
    await services.conflicts.resolve({
      orgId: f.orgId, namespaceId: f.namespaceId, factA: a.publicId, factB: b.publicId,
      action: "mark_review", actorId: f.userId,
    });
    const past = await services.facts.listRevisions(ctx, {
      subjectId: alice.id, recordedAsOf: before, history: false, includeDeprecated: false,
    });
    expect(past.items.map((r) => r.status)).toEqual(["published", "published"]);
    const current = await services.facts.revisions(ctx, a.publicId, {});
    expect(current.map((r) => r.status)).toEqual(["conflicted", "conflicted"]);
  });

  it("event revisions derive historical status from change_kind", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const event = await services.events.create({
      orgId: f.orgId, namespaceId: f.namespaceId, eventType: "meeting", subjectId: alice.id,
      occurredAt: new Date(T1), createdBy: f.userId,
    });
    await sql`update events set status = 'published' where id = ${event.id}`.execute(db);
    const v1RecordedAt = (await sql<{ recorded_at: Date }>`
      select recorded_at from event_revisions where event_id = ${event.id} and version = 1
    `.execute(db)).rows[0]!.recorded_at;
    await tick();
    await services.events.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: event.publicId,
      reason: "wrong date", updatedBy: f.userId,
    });
    const past = await services.events.revisions(ctx, event.publicId, { recordedAsOf: v1RecordedAt });
    expect(past.map((r) => [r.version, r.status])).toEqual([[1, "published"]]);
    const collection = await services.events.listRevisions(ctx, {
      subjectId: alice.id, recordedAsOf: v1RecordedAt, history: false, includeDeprecated: false,
    });
    expect(collection.items.map((r) => r.status)).toEqual(["published"]);
    const detail = await services.temporal.nodeDetail(ctx, f.graphPublicId, alice.publicId, { recordedAsOf: v1RecordedAt });
    expect(detail.events.map((r) => r.status)).toEqual(["published"]);
  });

  it("never-published drafts stay hidden from every recorded_as_of view", async () => {
    const { db, f, ctx, authority, services, alice } = await setup();
    const draft = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "draft" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    const draftEvent = await services.events.create({
      orgId: f.orgId, namespaceId: f.namespaceId, eventType: "meeting", subjectId: alice.id,
      occurredAt: new Date(T1), createdBy: f.userId,
    });
    // The event was created after the fact; use its v1 cognition so both
    // drafts exist at the queried instant.
    const recordedAt = (await sql<{ recorded_at: Date }>`
      select recorded_at from event_revisions where event_id = ${draftEvent.id} and version = 1
    `.execute(db)).rows[0]!.recorded_at;

    // Single-object history reports the draft status, never 'published'.
    expect(
      (await services.facts.revisions(ctx, draft.publicId, { recordedAsOf: recordedAt })).map((r) => r.status),
    ).toEqual(["proposed"]);
    expect(
      (await services.events.revisions(ctx, draftEvent.publicId, { recordedAsOf: recordedAt })).map((r) => r.status),
    ).toEqual(["proposed"]);

    // Collections, node detail and timeline exclude the drafts at any cognition.
    for (const includeDeprecated of [false, true]) {
      expect(
        (await services.facts.listRevisions(ctx, { subjectId: alice.id, recordedAsOf: recordedAt, history: false, includeDeprecated })).items,
      ).toHaveLength(0);
      expect(
        (await services.events.listRevisions(ctx, { subjectId: alice.id, recordedAsOf: recordedAt, history: false, includeDeprecated })).items,
      ).toHaveLength(0);
    }
    expect((await services.facts.list(ctx, { subjectId: alice.id, includeDeprecated: true })).items).toHaveLength(0);
    const detail = await services.temporal.nodeDetail(ctx, f.graphPublicId, alice.publicId, { recordedAsOf: recordedAt });
    expect(detail.facts).toHaveLength(0);
    expect(detail.events).toHaveLength(0);
    const timeline = await services.temporal.timeline(ctx, f.graphPublicId, alice.publicId, { recordedAsOf: recordedAt });
    expect(timeline.facts).toHaveLength(0);
    expect(timeline.events).toHaveLength(0);

    // HTTP: revision list and single-object history agree with GET detail.
    const app = server();
    registerFactRoutes(app, {
      facts: services.facts,
      entities: services.entities,
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => ({ orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0, kind: "user" as const }),
      },
      authorizer: allowed,
      authority,
      namespaceDirectory: { resolve: async (_orgId, ids) => ids.map(() => f.namespaceId) },
    });
    const cognition = recordedAt.toISOString();
    const list = await app.inject({
      method: "GET",
      url: `/v3/facts?namespace_id=${f.namespacePublicId}&revisions=true&recorded_as_of=${cognition}`,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(0);
    const history = await app.inject({
      method: "GET",
      url: `/v3/facts/${draft.publicId}/revisions?namespace_id=${f.namespacePublicId}&recorded_as_of=${cognition}`,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json().items.map((item: { status: string }) => item.status)).toEqual(["proposed"]);
    const single = await app.inject({
      method: "GET",
      url: `/v3/facts/${draft.publicId}?namespace_id=${f.namespacePublicId}`,
    });
    expect(single.json().fact.status).toBe("proposed");
    await app.close();

    // Publication is monotonic: once the parent reaches a formal status the
    // old cognition reads as published (curation flips status on publish).
    await sql`update facts set status = 'published' where id = ${draft.id}`.execute(db);
    expect(
      (await services.facts.revisions(ctx, draft.publicId, { recordedAsOf: recordedAt })).map((r) => r.status),
    ).toEqual(["published"]);
    expect(
      (await services.facts.listRevisions(ctx, { subjectId: alice.id, recordedAsOf: recordedAt, history: false, includeDeprecated: false })).items.map((r) => r.status),
    ).toEqual(["published"]);
  });

  it("relation conflicts use half-open overlap: sequential validity is not a conflict", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const bob = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob",
      properties: { name: "Bob" }, createdBy: f.userId, status: "published",
    });
    const ends = [{ id: alice.id, publicId: alice.publicId }, { id: bob.id, publicId: bob.publicId }];
    const r1 = await seedRelation(db, f, ends[0]!, ends[1]!);
    const r2 = await seedRelation(db, f, ends[0]!, ends[1]!);
    await sql`update relations set valid_from = ${new Date(T0)}, valid_to = ${new Date(T1)} where id = ${r1.id}`.execute(db);
    await sql`update relations set valid_from = ${new Date(T1)}, valid_to = null where id = ${r2.id}`.execute(db);
    expect((await services.conflicts.center(ctx, f.graphPublicId, {})).relationPairs).toHaveLength(0);
    // A third relation overlapping r2 forms exactly one pair.
    const r3 = await seedRelation(db, f, ends[0]!, ends[1]!);
    await sql`update relations set valid_from = ${new Date(T1)}, valid_to = null where id = ${r3.id}`.execute(db);
    const pairs = (await services.conflicts.center(ctx, f.graphPublicId, {})).relationPairs;
    expect(pairs).toHaveLength(1);
    expect([pairs[0]!.a.publicId, pairs[0]!.b.publicId].sort()).toEqual([r2.publicId, r3.publicId].sort());
  });

  it("deprecate waiting on a row lock records a timestamp after the wait", async () => {
    const { db, f, services, alice } = await setup();
    const fact = await publishedFact(db, services, f, alice.id, "v1", T0, null);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const holder = withTransaction(db, async (trx) => {
      await sql`select id from facts where id = ${fact.id} for update`.execute(trx);
      locked();
      await held;
    });
    await isLocked;
    const deprecating = services.facts.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      reason: "retracted", updatedBy: f.userId,
    });
    // Let the deprecate transaction start and queue on the row lock.
    await tick();
    await tick();
    const beforeRelease = new Date();
    await tick();
    release();
    await holder;
    await deprecating;
    // now() is transaction-start time and would precede beforeRelease;
    // clock_timestamp() is taken after the lock, so it must not.
    const revision = await sql<{ recorded_at: Date }>`
      select recorded_at from fact_revisions where fact_id = ${fact.id} and change_kind = 'deprecate'
    `.execute(db);
    expect(revision.rows[0]!.recorded_at.getTime()).toBeGreaterThanOrEqual(beforeRelease.getTime());
  });
});
