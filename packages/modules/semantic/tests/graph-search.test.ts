import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import {
  AppError,
  ConsumerRegistry,
  createServer,
  type AppServer,
  type Db,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { GraphReadContextAuthority, NamespaceRolePort } from "@corekg/permission";
import { EntityService } from "../src/application/entity-service.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import {
  GraphIndexService,
  type GraphIndexEmbeddingSource,
} from "../src/application/graph-index-service.js";
import { GraphSearchService } from "../src/application/graph-search-service.js";
import {
  createGraphIndexEnqueuer,
  GRAPH_INDEX_JOB_TYPE,
  GRAPH_INDEX_QUEUE,
} from "../src/application/graph-index-enqueuer.js";
import { registerGraphIndexConsumers } from "../src/application/graph-index-consumers.js";
import {
  eventContentHash,
  eventEmbeddingText,
  factContentHash,
  factEmbeddingText,
  relationContentHash,
  relationEmbeddingText,
} from "../src/domain/graph-search-content.js";
import { entityEmbeddingText } from "../src/domain/entity.js";
import type { FactValue } from "../src/domain/fact.js";
import type { GraphService } from "../src/application/graph-service.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresRelationRepository } from "../src/infrastructure/postgres-relation.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresGraphSearchRepository } from "../src/infrastructure/postgres-graph-search.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { registerGraphSearchRoutes } from "../src/interfaces/graph-search.routes.js";
import type { Authenticator, Authorizer, Caller } from "../src/interfaces/http.js";
import { dbAuthority, bindReadRole, fakeAuthority, fakeCtx, grantAcl, spaceReader } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph, type BoundGraphFixture } from "./support/fixtures.js";
import { seedAlias, seedEvent, seedFact, seedRelation, seedEvidenceLink } from "./support/operation-seeds.js";

const shortId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

function unitVector(index: number, mix = 0): number[] {
  const v = new Array<number>(1024).fill(0);
  v[index % 1024] = 1;
  if (mix > 0) v[(index + 1) % 1024] = mix;
  const norm = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
  return v.map((x) => x / norm);
}

function fakeEmbeddings(
  profileId: number | undefined,
  byText: Map<string, number[]>,
): GraphIndexEmbeddingSource {
  return {
    async primaryProfile() {
      return profileId === undefined ? undefined : { id: profileId, dimensions: 1024 };
    },
    async embed({ texts }) {
      return { vectors: texts.map((t) => byText.get(t) ?? null), failedIndices: [] };
    },
  };
}

const noEmbeddings: GraphIndexEmbeddingSource = {
  primaryProfile: async () => undefined,
  embed: async () => {
    throw new Error("embedding_unavailable");
  },
};

async function embeddingProfile(db: Db, orgId: number): Promise<number> {
  const provider = await sql<{ id: string }>`
    insert into model_providers (public_id, org_id, name, base_url)
    values (${shortId()}, ${orgId}, ${`prov-${shortId()}`}, 'http://embed.test') returning id
  `.execute(db);
  const profile = await sql<{ id: string }>`
    insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions, is_primary)
    values (${shortId()}, ${orgId}, ${Number(provider.rows[0]!.id)}, 'embedding', 'embed-test', 1024, true)
    returning id
  `.execute(db);
  return Number(profile.rows[0]!.id);
}

function repos(db: Db) {
  return {
    entities: new PostgresEntityRepository(db),
    relations: new PostgresRelationRepository(db),
    facts: new PostgresFactRepository(db),
    events: new PostgresEventRepository(db),
  };
}

function indexService(
  db: Db,
  embeddings: GraphIndexEmbeddingSource,
  authority: GraphReadContextAuthority = dbAuthority(db),
): GraphIndexService {
  return new GraphIndexService({
    authority,
    ...repos(db),
    vectors: new PostgresGraphSearchRepository(db),
    embeddings,
  });
}

function searchService(
  db: Db,
  embeddings: GraphIndexEmbeddingSource = noEmbeddings,
  authority: GraphReadContextAuthority = dbAuthority(db),
): GraphSearchService {
  return new GraphSearchService({
    authority,
    repos: repos(db),
    vectors: new PostgresGraphSearchRepository(db),
    embeddings,
  });
}

async function person(
  db: Db,
  f: BoundGraphFixture,
  name: string,
  visibility: "space" | "restricted" = "space",
) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entities = new EntityService(
    new PostgresEntityRepository(db),
    ontology,
    dbAuthority(db),
    new PostgresEntityTransactions(db),
  );
  return entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Person",
    name,
    properties: { name },
    createdBy: f.userId,
    status: "published",
    visibility,
  });
}

describe("graph search content hashes and embedding texts", () => {
  const validFrom = new Date("2026-01-01T00:00:00Z");
  const relationInput = {
    relationTypeId: 30,
    relationTypeName: "works_at",
    subjectId: 1,
    subjectName: "Alice",
    objectId: 2,
    objectName: "Acme",
    properties: { since: 2026 },
    validFrom,
    validTo: null,
    visibility: "space" as const,
  };

  it("relation hash is deterministic and covers structural fields", () => {
    const hash = relationContentHash(relationInput);
    expect(relationContentHash({ ...relationInput })).toBe(hash);
    expect(relationContentHash({ ...relationInput, subjectName: "Alicia" })).not.toBe(hash);
    expect(relationContentHash({ ...relationInput, properties: { since: 2027 } })).not.toBe(hash);
    expect(relationContentHash({ ...relationInput, validTo: new Date("2026-06-01T00:00:00Z") })).not.toBe(hash);
    expect(relationContentHash({ ...relationInput, visibility: "restricted" })).not.toBe(hash);
    expect(relationContentHash({ ...relationInput, relationTypeName: "knows" })).not.toBe(hash);
  });

  it("relation text joins names, type and properties; truncated to 2000 chars", () => {
    const text = relationEmbeddingText({
      subjectName: "Alice",
      relationTypeName: "works_at",
      objectName: "Acme",
      properties: { since: 2026 },
    });
    expect(text).toContain("Alice");
    expect(text).toContain("works_at");
    expect(text).toContain("Acme");
    expect(text).toContain("2026");
    const long = relationEmbeddingText({
      subjectName: "x".repeat(3000),
      relationTypeName: "works_at",
      objectName: "Acme",
      properties: {},
    });
    expect(long.length).toBeLessThanOrEqual(2000);
  });

  it("fact hash/text use the canonical fact value form", () => {
    const value: FactValue = { type: "string", value: "engineer" };
    const input = {
      subjectId: 1,
      subjectName: "Alice",
      predicate: "title",
      propertyKey: "title",
      value,
      validFrom,
      validTo: null,
      visibility: "space" as const,
    };
    const hash = factContentHash(input);
    expect(factContentHash({ ...input })).toBe(hash);
    expect(factContentHash({ ...input, value: { type: "string", value: "manager" } })).not.toBe(hash);
    expect(factContentHash({ ...input, subjectName: "Bob" })).not.toBe(hash);
    expect(factContentHash({ ...input, validTo: new Date("2026-06-01T00:00:00Z") })).not.toBe(hash);
    const text = factEmbeddingText({ subjectName: "Alice", predicate: "title", value });
    expect(text).toBe("Alice title engineer");
    const numeric = factEmbeddingText({
      subjectName: "Alice",
      predicate: "age",
      value: { type: "number", value: 42 },
    });
    expect(numeric).toBe("Alice age 42");
  });

  it("event hash covers occurredAt/properties; text includes subject and type", () => {
    const input = {
      subjectId: 1,
      subjectName: "Alice",
      eventType: "signed",
      occurredAt: validFrom,
      properties: { place: "Paris" },
      visibility: "space" as const,
    };
    const hash = eventContentHash(input);
    expect(eventContentHash({ ...input })).toBe(hash);
    expect(eventContentHash({ ...input, occurredAt: new Date("2026-02-01T00:00:00Z") })).not.toBe(hash);
    expect(eventContentHash({ ...input, properties: { place: "Berlin" } })).not.toBe(hash);
    expect(eventContentHash({ ...input, eventType: "left" })).not.toBe(hash);
    const text = eventEmbeddingText({ subjectName: "Alice", eventType: "signed", properties: { place: "Paris" } });
    expect(text).toContain("Alice");
    expect(text).toContain("signed");
    expect(text).toContain("Paris");
    expect(text.length).toBeLessThanOrEqual(2000);
  });
});

describeDb("graph search (task 3.3)", () => {
  const getDb = useTestDb();

  it("keyword search covers all four kinds, aliases, stable order and scores", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Alice Zhang");
    const bob = await person(db, f, "Bob Li");
    await seedAlias(db, f, alice, "Alicia");
    const relation = await seedRelation(db, f, alice, bob);
    const fact = await seedFact(db, f, alice, "title", "engineer");
    const event = await seedEvent(db, f, alice);
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, noEmbeddings, authority);

    const all = await service.search({ query: "alice", limit: 50 }, ctx);
    expect(all.degraded).toEqual([]);
    const kinds = new Set(all.hits.map((hit) => hit.kind));
    expect(kinds).toEqual(new Set(["entity", "relation", "fact", "event"]));
    const entityHit = all.hits.find((hit) => hit.kind === "entity" && hit.publicId === alice.publicId);
    expect(entityHit).toMatchObject({ title: "Alice Zhang" });
    expect(entityHit!.content).toContain("Alice Zhang");
    expect(entityHit!.score).toBeGreaterThan(0);
    expect(entityHit!.score).toBeLessThanOrEqual(1);
    expect(all.hits.some((hit) => hit.kind === "relation" && hit.publicId === relation.publicId)).toBe(true);
    expect(all.hits.some((hit) => hit.kind === "fact" && hit.publicId === fact.publicId)).toBe(true);
    expect(all.hits.some((hit) => hit.kind === "event" && hit.publicId === event.publicId)).toBe(true);
    // Stable order: score desc, then kind order entity→relation→fact→event, then publicId.
    const kindOrder = { entity: 0, relation: 1, fact: 2, event: 3 };
    for (let i = 1; i < all.hits.length; i += 1) {
      const a = all.hits[i - 1]!;
      const b = all.hits[i]!;
      const ordered =
        a.score > b.score ||
        (a.score === b.score && kindOrder[a.kind] < kindOrder[b.kind]) ||
        (a.score === b.score && a.kind === b.kind && a.publicId <= b.publicId);
      expect(ordered).toBe(true);
    }

    const alias = await service.search({ query: "Alicia", kinds: ["entity"], limit: 10 }, ctx);
    expect(alias.hits.map((hit) => hit.publicId)).toContain(alice.publicId);

    const relOnly = await service.search({ query: "RELATED_TO", limit: 10 }, ctx);
    expect(relOnly.hits.every((hit) => hit.kind === "relation")).toBe(true);
    expect(relOnly.hits.map((hit) => hit.publicId)).toContain(relation.publicId);

    const factOnly = await service.search({ query: "engineer", limit: 10 }, ctx);
    expect(factOnly.hits.map((hit) => hit.publicId)).toContain(fact.publicId);

    const eventOnly = await service.search({ query: "signed", limit: 10 }, ctx);
    expect(eventOnly.hits.map((hit) => hit.publicId)).toContain(event.publicId);
  });

  it("keyword cursor paginates the filtered result set without duplicates", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const names = ["Cursor Node 1", "Cursor Node 2", "Cursor Node 3"];
    const created = [];
    for (const name of names) created.push(await person(db, f, name));
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, noEmbeddings, authority);

    const page1 = await service.search({ query: "cursor node", limit: 2 }, ctx);
    expect(page1.hits).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await service.search({ query: "cursor node", limit: 2, cursor: page1.nextCursor! }, ctx);
    expect(page2.hits).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    const seen = [...page1.hits, ...page2.hits].map((hit) => hit.publicId);
    expect(new Set(seen).size).toBe(3);
    expect(seen.sort()).toEqual(created.map((e) => e.publicId).sort());

    await expect(
      service.search({ query: "cursor node", limit: 2, cursor: "%%%not-a-cursor" }, ctx),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400, message: "invalid_cursor" });
    await expect(service.search({ query: "   ", limit: 2 }, ctx)).rejects.toMatchObject({ status: 400 });
  });

  it("clamps limits and falls back to the default for non-finite values", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    for (const name of ["Clamp A", "Clamp B", "Clamp C"]) await person(db, f, name);
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, noEmbeddings, authority);
    const one = await service.search({ query: "clamp", limit: 0 }, ctx);
    expect(one.hits).toHaveLength(1);
    const nan = await service.search({ query: "clamp", limit: Number.NaN }, ctx);
    expect(nan.hits).toHaveLength(3);
    const inf = await service.search({ query: "clamp", limit: Number.POSITIVE_INFINITY }, ctx);
    expect(inf.hits).toHaveLength(3);
  });

  it("as_of filters entities, relation/fact validity windows and event occurrence", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Temporal Alice");
    const bob = await person(db, f, "Temporal Bob");
    const relation = await seedRelation(db, f, alice, bob);
    await seedFact(db, f, alice, "title", "engineer");
    await seedEvent(db, f, alice);
    await sql`
      update relations set valid_from = now() - interval '2 days', valid_to = now() - interval '1 day'
      where id = ${relation.id}
    `.execute(db);
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, noEmbeddings, authority);

    const past = new Date(Date.now() - 3 * 86400_000);
    const before = await service.search({ query: "temporal", limit: 50, asOf: past }, ctx);
    expect(before.hits).toEqual([]);

    const middle = new Date(Date.now() - 1.5 * 86400_000);
    const during = await service.search({ query: "RELATED_TO", limit: 50, asOf: middle }, ctx);
    expect(during.hits.map((hit) => hit.publicId)).toContain(relation.publicId);

    const now = await service.search({ query: "RELATED_TO", limit: 50, asOf: new Date() }, ctx);
    expect(now.hits.map((hit) => hit.publicId)).not.toContain(relation.publicId);

    const future = await service.search({ query: "temporal", limit: 50, asOf: new Date(Date.now() + 86400_000) }, ctx);
    expect(future.hits.length).toBeGreaterThanOrEqual(2);
  });

  it("pushes ACL and live filters into SQL before limit/count for every kind", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Visible Alice");
    const secret = await person(db, f, "Secret Alice", "restricted");
    const relation = await seedRelation(db, f, alice, secret);
    const fact = await seedFact(db, f, secret, "title", "engineer");
    const event = await seedEvent(db, f, secret);
    const hiddenEvent = await seedEvent(db, f, alice);
    await sql`update events set visibility = 'restricted' where id = ${hiddenEvent.id}`.execute(db);
    const deadPeer = await person(db, f, "Dead Alice");
    const dead = await seedRelation(db, f, alice, deadPeer);
    await sql`update relations set status = 'deprecated' where id = ${dead.id}`.execute(db);
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, noEmbeddings, authority);

    // limit 1 must still return a readable entity, never the restricted one.
    const limited = await service.search({ query: "alice", kinds: ["entity"], limit: 1 }, ctx);
    expect(limited.hits).toHaveLength(1);
    expect(limited.hits[0]!.publicId).not.toBe(secret.publicId);

    const all = await service.search({ query: "alice", limit: 50 }, ctx);
    const ids = all.hits.map((hit) => hit.publicId);
    expect(ids).not.toContain(secret.publicId);
    expect(ids).not.toContain(relation.publicId);
    expect(ids).not.toContain(fact.publicId);
    expect(ids).not.toContain(event.publicId);
    expect(ids).not.toContain(hiddenEvent.publicId);
    expect(ids).not.toContain(dead.publicId);

    // Granting the restricted entity read makes it (and its dependents) visible.
    await grantAcl(db, {
      orgId: f.orgId, namespaceId: f.namespaceId, resourceType: "entity",
      resourceId: secret.id, userId: f.userId, effect: "allow",
    });
    const granted = await service.search({ query: "alice", limit: 50 }, ctx);
    const grantedIds = granted.hits.map((hit) => hit.publicId);
    expect(grantedIds).toContain(secret.publicId);
    expect(grantedIds).toContain(relation.publicId);
    expect(grantedIds).toContain(fact.publicId);
    expect(grantedIds).toContain(event.publicId);
    expect(grantedIds).not.toContain(hiddenEvent.publicId);
  });

  it("returns only ACL-readable evidence, independent of target visibility", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Evidence Alice");
    const link = await seedEvidenceLink(db, f, "entity", alice);
    const { authority, ctx } = await spaceReader(db, f);
    // Anchor rows are default-deny: evidence needs explicit document/passage/evidence reads.
    await bindReadRole(db, {
      orgId: f.orgId, namespaceId: f.namespaceId, userId: f.userId,
      resourceTypes: ["document", "passage", "evidence"],
    });
    const service = searchService(db, noEmbeddings, authority);

    const withEvidence = await service.search({ query: "evidence alice", kinds: ["entity"], limit: 5 }, ctx);
    const hit = withEvidence.hits.find((item) => item.publicId === alice.publicId)!;
    expect(hit.evidence).toHaveLength(1);
    expect(hit.evidence[0]).toMatchObject({
      publicId: link.evidencePublicId,
      type: "document_passage",
      content: "evidence summary",
    });
    expect(hit.evidence[0]!.blockId).toBeTruthy();

    const doc = await sql<{ id: string }>`
      select id from documents where public_id = ${link.documentPublicId}
    `.execute(db);
    await grantAcl(db, {
      orgId: f.orgId, namespaceId: f.namespaceId, resourceType: "document",
      resourceId: Number(doc.rows[0]!.id), userId: f.userId, effect: "deny",
    });
    const denied = await service.search({ query: "evidence alice", kinds: ["entity"], limit: 5 }, ctx);
    const deniedHit = denied.hits.find((item) => item.publicId === alice.publicId)!;
    expect(deniedHit).toBeDefined();
    expect(deniedHit.evidence).toEqual([]);
  });

  it("indexes and semantically searches relations, facts and events", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Semantic Alice");
    const bob = await person(db, f, "Semantic Bob");
    const relation = await seedRelation(db, f, alice, bob);
    const fact = await seedFact(db, f, alice, "title", "engineer");
    const event = await seedEvent(db, f, alice);
    const profileId = await embeddingProfile(db, f.orgId);
    const relationText = relationEmbeddingText({
      subjectName: "Semantic Alice", relationTypeName: "RELATED_TO", objectName: "Semantic Bob", properties: {},
    });
    const factText = factEmbeddingText({
      subjectName: "Semantic Alice", predicate: "title", value: { type: "string", value: "engineer" },
    });
    const eventText = eventEmbeddingText({ subjectName: "Semantic Alice", eventType: "signed", properties: {} });
    const byText = new Map<string, number[]>([
      [relationText, unitVector(2)],
      [factText, unitVector(3)],
      [eventText, unitVector(4)],
      ["find relation", unitVector(2)],
      ["find fact", unitVector(3)],
      ["find event", unitVector(4)],
    ]);
    const embeddings = fakeEmbeddings(profileId, byText);
    const indexer = indexService(db, embeddings);
    for (const [targetType, targetId] of [
      ["relation", relation.id],
      ["fact", fact.id],
      ["event", event.id],
    ] as const) {
      const result = await indexer.indexTarget({ orgId: f.orgId, namespaceId: f.namespaceId, targetType, targetId });
      expect(result.status).toBe("indexed");
    }
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, embeddings, authority);

    const rel = await service.search({ query: "find relation", kinds: ["relation"], mode: "semantic", limit: 5 }, ctx);
    expect(rel.degraded).toEqual([]);
    expect(rel.hits[0]).toMatchObject({ kind: "relation", publicId: relation.publicId });
    expect(rel.hits[0]!.title).toContain("RELATED_TO");
    expect(rel.hits[0]!.score).toBeGreaterThan(0.99);

    const factResult = await service.search({ query: "find fact", kinds: ["fact"], mode: "semantic", limit: 5 }, ctx);
    expect(factResult.hits[0]).toMatchObject({ kind: "fact", publicId: fact.publicId });
    expect(factResult.hits[0]!.content).toContain("engineer");

    const eventResult = await service.search({ query: "find event", kinds: ["event"], mode: "semantic", limit: 5 }, ctx);
    expect(eventResult.hits[0]).toMatchObject({ kind: "event", publicId: event.publicId });
    expect(eventResult.hits[0]!.title).toContain("signed");
  });

  it("drops stale semantic hits (version/hash drift, dead rows, as_of) with index_stale_fallback", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Stale Alice");
    const profileId = await embeddingProfile(db, f.orgId);
    const text = entityEmbeddingText("Stale Alice", []);
    const byText = new Map<string, number[]>([[text, unitVector(1)], ["stale query", unitVector(1)]]);
    const embeddings = fakeEmbeddings(profileId, byText);
    const indexer = indexService(db, embeddings);
    expect((await indexer.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id })).status).toBe("indexed");
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, embeddings, authority);

    const fresh = await service.search({ query: "stale query", mode: "semantic", limit: 5 }, ctx);
    expect(fresh.hits.map((hit) => hit.publicId)).toEqual([alice.publicId]);
    expect(fresh.degraded).toEqual([]);

    // Hash drift at equal version (alias-style content change).
    await sql`update entities set canonical_name = 'Stale Alice II' where id = ${alice.id}`.execute(db);
    const drifted = await service.search({ query: "stale query", mode: "semantic", limit: 5 }, ctx);
    expect(drifted.hits).toEqual([]);
    expect(drifted.degraded).toContain("index_stale_fallback");
    await sql`update entities set canonical_name = 'Stale Alice' where id = ${alice.id}`.execute(db);

    // Version drift.
    await sql`update entities set version = version + 1 where id = ${alice.id}`.execute(db);
    const bumped = await service.search({ query: "stale query", mode: "semantic", limit: 5 }, ctx);
    expect(bumped.hits).toEqual([]);
    expect(bumped.degraded).toContain("index_stale_fallback");
    await sql`update entities set version = version - 1 where id = ${alice.id}`.execute(db);

    // as_of before creation: the current row no longer satisfies the predicate.
    const past = await service.search(
      { query: "stale query", mode: "semantic", limit: 5, asOf: new Date(Date.now() - 86400_000) },
      ctx,
    );
    expect(past.hits).toEqual([]);
    expect(past.degraded).toContain("index_stale_fallback");

    // Dead rows never surface.
    await sql`update entities set status = 'deprecated' where id = ${alice.id}`.execute(db);
    const dead = await service.search({ query: "stale query", mode: "semantic", limit: 5 }, ctx);
    expect(dead.hits).toEqual([]);
  });

  it("degrades semantic failures explicitly and keeps keyword results in hybrid", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Hybrid Alice");
    const { authority, ctx } = await spaceReader(db, f);

    const noProfile = searchService(db, fakeEmbeddings(undefined, new Map()), authority);
    const semantic = await noProfile.search({ query: "hybrid alice", mode: "semantic", limit: 5 }, ctx);
    expect(semantic.hits).toEqual([]);
    expect(semantic.degraded).toEqual(["embedding_unavailable"]);
    const hybridNoProfile = await noProfile.search({ query: "hybrid alice", mode: "hybrid", limit: 5 }, ctx);
    expect(hybridNoProfile.hits.map((hit) => hit.publicId)).toContain(alice.publicId);
    expect(hybridNoProfile.degraded).toContain("embedding_unavailable");

    const profileId = await embeddingProfile(db, f.orgId);
    const failing = fakeEmbeddings(profileId, new Map());
    const failedService = searchService(db, failing, authority);
    const failed = await failedService.search({ query: "hybrid alice", mode: "semantic", limit: 5 }, ctx);
    expect(failed.hits).toEqual([]);
    expect(failed.degraded).toEqual(["embedding_failed"]);
    const hybridFailed = await failedService.search({ query: "hybrid alice", mode: "hybrid", limit: 5 }, ctx);
    expect(hybridFailed.hits.map((hit) => hit.publicId)).toContain(alice.publicId);
    expect(hybridFailed.degraded).toContain("embedding_failed");
  });

  it("hybrid fuses keyword and semantic rankings with RRF", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Fusion Alice");
    await person(db, f, "Fusion Bob");
    const profileId = await embeddingProfile(db, f.orgId);
    const text = entityEmbeddingText("Fusion Alice", []);
    const byText = new Map<string, number[]>([[text, unitVector(1)], ["fusion alice", unitVector(1)]]);
    const embeddings = fakeEmbeddings(profileId, byText);
    const indexer = indexService(db, embeddings);
    await indexer.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id });
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, embeddings, authority);

    const hybrid = await service.search({ query: "fusion alice", mode: "hybrid", kinds: ["entity"], limit: 5 }, ctx);
    expect(hybrid.degraded).toEqual([]);
    expect(hybrid.hits[0]!.publicId).toBe(alice.publicId);
    // Rank 1 in both lists: 0.7/(60+1) + 0.3/(60+1) = 1/61.
    expect(hybrid.hits[0]!.score).toBeCloseTo(1 / 61, 10);
    expect(hybrid.hits[0]!.title).toBe("Fusion Alice");

    // Cursor over the fused list.
    const page1 = await service.search({ query: "fusion", mode: "hybrid", kinds: ["entity"], limit: 1 }, ctx);
    expect(page1.hits).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await service.search(
      { query: "fusion", mode: "hybrid", kinds: ["entity"], limit: 1, cursor: page1.nextCursor! },
      ctx,
    );
    expect(page2.hits).toHaveLength(1);
    expect(page2.hits[0]!.publicId).not.toBe(page1.hits[0]!.publicId);
  });

  it("indexTarget invalidates dead targets and removes missing ones for all kinds", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Lifecycle Alice");
    const bob = await person(db, f, "Lifecycle Bob");
    const relation = await seedRelation(db, f, alice, bob);
    const fact = await seedFact(db, f, alice, "title", "engineer");
    const event = await seedEvent(db, f, alice);
    const profileId = await embeddingProfile(db, f.orgId);
    const indexer = indexService(db, fakeEmbeddings(profileId, new Map([["x", unitVector(1)]])));
    const target = (targetType: "relation" | "fact" | "event", targetId: number) => ({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType, targetId,
    });

    await sql`update relations set status = 'deprecated' where id = ${relation.id}`.execute(db);
    expect((await indexer.indexTarget(target("relation", relation.id))).status).toBe("invalidated");
    await sql`update facts set status = 'proposed' where id = ${fact.id}`.execute(db);
    expect((await indexer.indexTarget(target("fact", fact.id))).status).toBe("invalidated");
    await sql`update events set status = 'deprecated' where id = ${event.id}`.execute(db);
    expect((await indexer.indexTarget(target("event", event.id))).status).toBe("invalidated");

    expect((await indexer.indexTarget(target("relation", 99999999))).status).toBe("removed");
    expect((await indexer.indexTarget(target("fact", 99999999))).status).toBe("removed");
    expect((await indexer.indexTarget(target("event", 99999999))).status).toBe("removed");

    // Cross-namespace targets are treated as missing, never indexed.
    const other = await createBoundGraph(db);
    expect((await indexer.indexTarget({
      orgId: other.orgId, namespaceId: other.namespaceId, targetType: "relation", targetId: relation.id,
    })).status).toBe("removed");
  });

  it("enqueuer keys and payloads carry the target kind", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const enqueuer = createGraphIndexEnqueuer(db);
    const result = await enqueuer.submit({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "fact", targetId: 42, version: 5,
    });
    expect(result.created).toBe(true);
    const job = await sql<{ job_type: string; idempotency_key: string; payload: Record<string, unknown> }>`
      select job_type, idempotency_key, payload from jobs
      where namespace_id = ${f.namespaceId} and queue = ${GRAPH_INDEX_QUEUE}
    `.execute(db);
    expect(job.rows).toHaveLength(1);
    expect(job.rows[0]!.job_type).toBe(GRAPH_INDEX_JOB_TYPE);
    expect(GRAPH_INDEX_JOB_TYPE).toBe("graph.index.target");
    expect(job.rows[0]!.idempotency_key).toBe(`graph-index:${f.namespaceId}:fact:42:v5`);
    expect(job.rows[0]!.payload).toMatchObject({ targetType: "fact", targetId: 42, version: 5 });
    const again = await enqueuer.submit({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "fact", targetId: 42, version: 5,
    });
    expect(again.created).toBe(false);
  });

  it("consumers cover fact/event lifecycles, relation targets and legacy entity payloads", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const submitted: Array<{ targetType: string; targetId: number; version: number }> = [];
    const registry = new ConsumerRegistry();
    registerGraphIndexConsumers(registry, {
      enqueue: {
        submit: async (input) => {
          submitted.push({ targetType: input.targetType, targetId: input.targetId, version: input.version });
          return { created: true };
        },
      },
      relations: { relationEndpoints: async () => ({ subjectId: 7, objectId: 8 }) },
    });
    const envelope = (eventType: string, payload: Record<string, unknown>): EventEnvelope => ({
      event_id: shortId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: eventType.split(".")[0]!,
      aggregate_id: "42",
      aggregate_version: 3,
      org_id: String(f.orgId),
      namespace_id: String(f.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: shortId(),
      payload,
    });
    const dispatch = async (eventType: string, payload: Record<string, unknown>) => {
      for (const consumer of registry.consumersFor(eventType)) {
        await consumer.handler(envelope(eventType, payload));
      }
    };

    await dispatch("fact.published", { fact_id: "11" });
    await dispatch("fact.proposed", { fact_id: "12" });
    await dispatch("fact.updated", { fact_id: "13" });
    await dispatch("fact.deprecated", { fact_id: "14" });
    await dispatch("event.created", { event_id: "21" });
    await dispatch("event.published", { event_id: "22" });
    await dispatch("event.updated", { event_id: "23" });
    await dispatch("event.deprecated", { event_id: "24" });
    await dispatch("relation.updated", { relation_id: "9" });
    await dispatch("entity.merged", { source_entity_id: "1", target_entity_id: "2" });
    expect(submitted).toEqual([
      { targetType: "fact", targetId: 11, version: 3 },
      { targetType: "fact", targetId: 12, version: 3 },
      { targetType: "fact", targetId: 13, version: 3 },
      { targetType: "fact", targetId: 14, version: 3 },
      { targetType: "event", targetId: 21, version: 3 },
      { targetType: "event", targetId: 22, version: 3 },
      { targetType: "event", targetId: 23, version: 3 },
      { targetType: "event", targetId: 24, version: 3 },
      { targetType: "relation", targetId: 9, version: 3 },
      { targetType: "entity", targetId: 7, version: 3 },
      { targetType: "entity", targetId: 8, version: 3 },
      { targetType: "entity", targetId: 1, version: 3 },
      { targetType: "entity", targetId: 2, version: 3 },
    ]);

    await expect(dispatch("fact.published", {})).rejects.toThrow("fact.published missing fact_id");
    await expect(dispatch("event.updated", {})).rejects.toThrow("event.updated missing event_id");

    const gated = new ConsumerRegistry();
    const gatedSubmitted: number[] = [];
    const disabledGate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async () => undefined,
    };
    registerGraphIndexConsumers(gated, {
      enqueue: {
        submit: async (input) => {
          gatedSubmitted.push(input.targetId);
          return { created: true };
        },
      },
      relations: { relationEndpoints: async () => ({ subjectId: 7, objectId: 8 }) },
      gate: disabledGate,
    });
    for (const consumer of gated.consumersFor("fact.published")) {
      await consumer.handler(envelope("fact.published", { fact_id: "11" }));
    }
    expect(gatedSubmitted).toEqual([]);
  });

  it("fails closed for forged, cross-namespace and foreign-authority contexts", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    await person(db, f, "Guard Alice");
    const { authority } = await spaceReader(db, f);
    const service = searchService(db, noEmbeddings, authority);

    const foreign = await fakeCtx(fakeAuthority(), f.namespaceId, f.orgId);
    await expect(service.search({ query: "guard", limit: 5 }, foreign)).rejects.toMatchObject({
      status: 403,
      code: "permission_denied",
      message: "graph_read_context_invalid",
    });

    const otherNs = await createBoundGraph(db, { orgId: f.orgId });
    await bindReadRole(db, {
      orgId: otherNs.orgId,
      namespaceId: otherNs.namespaceId,
      userId: f.userId,
      resourceTypes: ["space"],
    });
    const crossCtx = await authority.issue({
      caller: { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0 },
      namespaceId: otherNs.namespaceId,
      resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
    });
    // A context for another namespace searches that namespace, never this one.
    const result = await service.search({ query: "guard", limit: 5 }, crossCtx);
    expect(result.hits).toEqual([]);
  });
});

describeDb("graph search routes (task 3.3)", () => {
  const getDb = useTestDb();

  function server(): AppServer {
    return createServer({
      service: "semantic-search-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
  }

  async function harness(db: Db, f: BoundGraphFixture, options: {
    roles?: string[];
    gate?: NamespacePluginGate;
    callerKind?: "user" | "api_key";
    apiKeyId?: number;
    rebuild?: (input: { orgId: number; namespaceId: number }) => Promise<{ enqueued: number }>;
  } = {}) {
    const { authority } = await spaceReader(db, f);
    const caller: Caller = {
      orgId: f.orgId,
      userId: f.userId,
      uinId: 0,
      employeeId: 0,
      kind: options.callerKind ?? "user",
      ...(options.apiKeyId === undefined ? {} : { apiKeyId: options.apiKeyId }),
    };
    const authenticator: Authenticator = {
      authenticate: async () => undefined,
      principalOf: () => caller,
    };
    const authorizer: Authorizer = { require: async () => undefined };
    const graphRow = {
      id: f.graphId,
      publicId: f.graphPublicId,
      orgId: f.orgId,
      namespaceId: f.namespaceId,
    } as unknown as KnowledgeGraph;
    const graphs = {
      get: async (orgId: number, publicId: string) => {
        if (orgId !== f.orgId || publicId !== f.graphPublicId) {
          throw new AppError("not_found", 404, "graph not found");
        }
        return graphRow;
      },
    } as unknown as GraphService;
    const namespaceRoles: NamespaceRolePort = { roleNames: async () => options.roles ?? ["manager"] };
    const rebuildCalls: Array<{ orgId: number; namespaceId: number }> = [];
    const app = server();
    registerGraphSearchRoutes(app, {
      authenticator,
      authorizer,
      graphs,
      authority,
      service: searchService(db, noEmbeddings, authority),
      gate: options.gate,
      namespaceRoles,
      rebuild: async (input) => {
        rebuildCalls.push(input);
        return options.rebuild ? options.rebuild(input) : { enqueued: 3 };
      },
    });
    return { app, rebuildCalls };
  }

  it("GET nodes/search returns the contract shape and validates parameters", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const alice = await person(db, f, "Route Alice");
    await seedEvidenceLink(db, f, "entity", alice);
    await bindReadRole(db, {
      orgId: f.orgId, namespaceId: f.namespaceId, userId: f.userId,
      resourceTypes: ["document", "passage", "evidence"],
    });
    const { app } = await harness(db, f);

    const response = await app.inject({
      method: "GET",
      url: `/v3/graphs/${f.graphPublicId}/nodes/search?q=route alice&limit=5`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      items: Array<{
        kind: string; public_id: string; title: string; content: string; score: number;
        evidence: Array<{ public_id: string; type: string; page: number | null; block_id: string | null; content: string }>;
      }>;
      next_cursor: string | null;
      degraded: string[];
    };
    expect(body.degraded).toEqual([]);
    expect(body.next_cursor).toBeNull();
    const hit = body.items.find((item) => item.public_id === alice.publicId)!;
    expect(hit.kind).toBe("entity");
    expect(hit.title).toBe("Route Alice");
    expect(hit.score).toBeGreaterThan(0);
    expect(hit.evidence).toHaveLength(1);
    expect(hit.evidence[0]).toMatchObject({ type: "document_passage", content: "evidence summary" });

    // Explicit modes/kinds/cursor/as_of pass through.
    const semantic = await app.inject({
      method: "GET",
      url: `/v3/graphs/${f.graphPublicId}/nodes/search?q=route&mode=semantic&kinds=entity,fact&as_of=2026-12-01T00:00:00Z`,
    });
    expect(semantic.statusCode).toBe(200);
    expect((semantic.json() as { degraded: string[] }).degraded).toContain("embedding_unavailable");

    for (const url of [
      `/v3/graphs/${f.graphPublicId}/nodes/search`,
      `/v3/graphs/${f.graphPublicId}/nodes/search?q=`,
      `/v3/graphs/${f.graphPublicId}/nodes/search?q=x&kinds=bogus`,
      `/v3/graphs/${f.graphPublicId}/nodes/search?q=x&kinds=`,
      `/v3/graphs/${f.graphPublicId}/nodes/search?q=x&mode=bogus`,
      `/v3/graphs/${f.graphPublicId}/nodes/search?q=x&cursor=%%%bad`,
      `/v3/graphs/${f.graphPublicId}/nodes/search?q=x&limit=0`,
    ]) {
      const bad = await app.inject({ method: "GET", url });
      expect(bad.statusCode).toBe(400);
    }
    await app.close();
  });

  it("POST search-index/rebuild enforces write, gate and manager/owner role", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const url = `/v3/graphs/${f.graphPublicId}/search-index/rebuild`;

    const ok = await harness(db, f, { roles: ["manager"] });
    const response = await ok.app.inject({ method: "POST", url });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ enqueued: 3 });
    expect(ok.rebuildCalls).toEqual([{ orgId: f.orgId, namespaceId: f.namespaceId }]);
    await ok.app.close();

    const owner = await harness(db, f, { roles: ["owner"] });
    expect((await owner.app.inject({ method: "POST", url })).statusCode).toBe(200);
    await owner.app.close();

    const noRole = await harness(db, f, { roles: ["member"] });
    const denied = await noRole.app.inject({ method: "POST", url });
    expect(denied.statusCode).toBe(403);
    expect((denied.json() as { code: string }).code).toBe("reviewer_role_required");
    expect(noRole.rebuildCalls).toEqual([]);
    await noRole.app.close();

    const apiKeyNoId = await harness(db, f, { callerKind: "api_key", roles: ["manager"] });
    const keyDenied = await apiKeyNoId.app.inject({ method: "POST", url });
    expect(keyDenied.statusCode).toBe(403);
    expect((keyDenied.json() as { code: string }).code).toBe("reviewer_role_required");
    await apiKeyNoId.app.close();

    const disabledGate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async (_ns, key) => {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      },
    };
    const gated = await harness(db, f, { gate: disabledGate });
    const gatedResponse = await gated.app.inject({ method: "POST", url });
    expect(gatedResponse.statusCode).toBe(409);
    expect(gated.rebuildCalls).toEqual([]);
    await gated.app.close();
  });

  it("trgm migration creates GIN indexes on the authoritative keyword columns", async () => {
    const db = getDb();
    const rows = await sql<{ tablename: string; indexdef: string }>`
      select tablename, indexdef from pg_indexes
      where schemaname = current_schema()
        and tablename in ('entities', 'entity_aliases', 'ontology_relations', 'facts', 'events')
        and indexdef ilike '%gin%' and indexdef ilike '%gin_trgm_ops%'
    `.execute(db);
    const byTable = new Map<string, number>();
    for (const row of rows.rows) byTable.set(row.tablename, (byTable.get(row.tablename) ?? 0) + 1);
    expect(byTable.get("entities")).toBe(2);
    expect(byTable.get("entity_aliases")).toBe(2);
    expect(byTable.get("ontology_relations")).toBe(1);
    expect(byTable.get("facts")).toBe(2);
    expect(byTable.get("events")).toBe(1);
  });
});
