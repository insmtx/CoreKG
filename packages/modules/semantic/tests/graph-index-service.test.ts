import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { AppError, ConsumerRegistry, PostgresOutboxWriter, type Db } from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { GraphReadContextAuthority } from "@corekg/permission";
import { EntityService } from "../src/application/entity-service.js";
import { RelationService } from "../src/application/relation-service.js";
import { EntityOperationService } from "../src/application/entity-operation-service.js";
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
import { entityContentHash, entityEmbeddingText } from "../src/domain/entity.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../src/infrastructure/postgres-entity.repository.js";
import {
  PostgresRelationRepository,
  PostgresRelationTransactions,
} from "../src/infrastructure/postgres-relation.repository.js";
import { PostgresGraphSearchRepository } from "../src/infrastructure/postgres-graph-search.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresEntityOperationTransactions } from "../src/infrastructure/postgres-entity-operation.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresResolutionRepository } from "../src/infrastructure/postgres-resolution.repository.js";
import { createGraphPublicationWriter } from "../src/infrastructure/graph-publication.writer.js";
import { dbAuthority, grantAcl, spaceReader } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph, type BoundGraphFixture } from "./support/fixtures.js";
import { seedAlias, seedEvent, seedFact, seedRelation } from "./support/operation-seeds.js";

const shortId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Unit basis vector; `mix` adds a controlled cosine neighbor component. */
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

function writeServices(db: Db, authority: GraphReadContextAuthority = dbAuthority(db)) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entityRepository = new PostgresEntityRepository(db);
  const entities = new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db));
  const relations = new RelationService(
    new PostgresRelationRepository(db),
    entityRepository,
    ontology,
    authority,
    new PostgresRelationTransactions(db),
  );
  const operations = new EntityOperationService(
    new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter()),
    ontology,
  );
  return { ontology, entities, relations, operations, entityRepository };
}

function indexService(
  db: Db,
  embeddings: GraphIndexEmbeddingSource,
  authority: GraphReadContextAuthority = dbAuthority(db),
): GraphIndexService {
  return new GraphIndexService({
    authority,
    entities: new PostgresEntityRepository(db),
    relations: new PostgresRelationRepository(db),
    facts: new PostgresFactRepository(db),
    events: new PostgresEventRepository(db),
    vectors: new PostgresGraphSearchRepository(db),
    embeddings,
  });
}

function searchService(
  db: Db,
  embeddings: GraphIndexEmbeddingSource,
  authority: GraphReadContextAuthority = dbAuthority(db),
): GraphSearchService {
  return new GraphSearchService({
    authority,
    repos: {
      entities: new PostgresEntityRepository(db),
      relations: new PostgresRelationRepository(db),
      facts: new PostgresFactRepository(db),
      events: new PostgresEventRepository(db),
    },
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
  const { entities } = writeServices(db);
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

async function outboxEvents(db: Db, namespaceId: number, eventType?: string) {
  const rows = await sql<{
    event_type: string;
    aggregate_type: string;
    aggregate_id: string;
    aggregate_version: string;
    payload: Record<string, unknown>;
  }>`
    select event_type, aggregate_type, aggregate_id, aggregate_version, payload
    from outbox_events
    where namespace_id = ${namespaceId}
      ${eventType === undefined ? sql`` : sql`and event_type = ${eventType}`}
    order by id
  `.execute(db);
  return rows.rows;
}

async function vectorRow(db: Db, namespaceId: number, entityId: number) {
  const rows = await sql<{
    target_version: number;
    content_hash: string;
    status: string;
    model_profile_id: string;
  }>`
    select target_version, content_hash, status, model_profile_id
    from graph_search_vectors
    where namespace_id = ${namespaceId} and target_type = 'entity' and target_id = ${entityId}
  `.execute(db);
  return rows.rows[0];
}

// ---------------------------------------------------------------------------
// pure domain hash
// ---------------------------------------------------------------------------

describe("entityContentHash", () => {
  const base = {
    canonicalName: "Alice",
    normalizedName: "alice",
    classId: 10,
    classKey: "person",
    properties: { name: "Alice", title: "engineer" },
    aliases: ["ali", "alicia"],
  };

  it("is stable under alias order/duplicates and property key order", () => {
    const a = entityContentHash(base);
    const b = entityContentHash({
      ...base,
      properties: { title: "engineer", name: "Alice" },
      aliases: ["alicia", "ali", "ali"],
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when name, class, properties or aliases change", () => {
    const a = entityContentHash(base);
    expect(entityContentHash({ ...base, canonicalName: "Alicia" })).not.toBe(a);
    expect(entityContentHash({ ...base, classId: 11 })).not.toBe(a);
    expect(entityContentHash({ ...base, properties: { name: "Alice" } })).not.toBe(a);
    expect(entityContentHash({ ...base, aliases: ["ali"] })).not.toBe(a);
  });
});

// ---------------------------------------------------------------------------
// real PostgreSQL behavior
// ---------------------------------------------------------------------------

describeDb("graph index and search (real PG)", () => {
  const getDb = useTestDb();

  it("index job upserts one active vector; duplicate consumption is idempotent", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const alice = await person(db, f, "Alice");
    const text = entityEmbeddingText(alice.canonicalName, []);
    const service = indexService(db, fakeEmbeddings(profileId, new Map([[text, unitVector(0)]])));

    const first = await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id });
    const second = await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id });
    expect(first.status).toBe("indexed");
    expect(second.status).toBe("indexed");

    const rows = await sql<{ count: number }>`
      select count(*)::int as count from graph_search_vectors
      where namespace_id = ${f.namespaceId} and target_id = ${alice.id}
    `.execute(db);
    expect(rows.rows[0]!.count).toBe(1);
    const row = await vectorRow(db, f.namespaceId, alice.id);
    expect(row!.status).toBe("active");
    expect(row!.target_version).toBe(alice.version);
    expect(Number(row!.model_profile_id)).toBe(profileId);
    expect(row!.content_hash).toBe(
      entityContentHash({
        canonicalName: alice.canonicalName,
        normalizedName: alice.normalizedName,
        classId: alice.classId,
        classKey: alice.classKey,
        properties: alice.properties,
        aliases: [],
      }),
    );
  });

  it("a stale version cannot overwrite a newer index; equal version refreshes", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const alice = await person(db, f, "Alice");
    const vectors = new PostgresGraphSearchRepository(db);
    const base = {
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      targetType: "entity" as const,
      targetId: alice.id,
      targetPublicId: alice.publicId,
      modelProfileId: profileId,
      embedding: unitVector(0),
    };
    await vectors.upsert({ ...base, targetVersion: alice.version + 1, contentHash: "new" });
    await vectors.upsert({ ...base, targetVersion: alice.version, contentHash: "old" });
    let row = await vectorRow(db, f.namespaceId, alice.id);
    expect(row!.target_version).toBe(alice.version + 1);
    expect(row!.content_hash).toBe("new");
    // Aliases change without an entity version bump: equal versions must refresh.
    await vectors.upsert({ ...base, targetVersion: alice.version + 1, contentHash: "refreshed" });
    row = await vectorRow(db, f.namespaceId, alice.id);
    expect(row!.content_hash).toBe("refreshed");
  });

  it("deprecate and merge invalidate the vector; hard delete removes it", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const { entities, operations } = writeServices(db);
    const writer = createGraphPublicationWriter(db);
    const byText = new Map([
      [entityEmbeddingText("Deprecated Dan", []), unitVector(0)],
      [entityEmbeddingText("Alicia", []), unitVector(1)],
      [entityEmbeddingText("Gone Gary", []), unitVector(2)],
    ]);
    const service = indexService(db, fakeEmbeddings(profileId, byText));

    const deprecated = await person(db, f, "Deprecated Dan");
    await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: deprecated.id });
    await writer.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity",
      targetPublicId: deprecated.publicId, actorId: f.userId, reason: "retire",
    });
    expect(
      (await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: deprecated.id })).status,
    ).toBe("invalidated");
    expect((await vectorRow(db, f.namespaceId, deprecated.id))!.status).toBe("stale");

    const alice = await person(db, f, "Alice");
    const alicia = await person(db, f, "Alicia");
    await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alicia.id });
    await operations.merge({
      orgId: f.orgId, namespaceId: f.namespaceId,
      canonicalPublicId: alice.publicId, mergedPublicId: alicia.publicId,
      actorId: f.userId, reason: "same", idempotencyKey: `merge-${shortId()}`,
    });
    expect(
      (await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alicia.id })).status,
    ).toBe("invalidated");
    expect((await vectorRow(db, f.namespaceId, alicia.id))!.status).toBe("stale");

    const gone = await person(db, f, "Gone Gary");
    await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: gone.id });
    await sql`delete from entities where id = ${gone.id}`.execute(db);
    expect(
      (await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: gone.id })).status,
    ).toBe("removed");
    expect(await vectorRow(db, f.namespaceId, gone.id)).toBeUndefined();
    // The entity service is still usable after the hard delete (no dangling writes).
    expect(await entities.get(f.orgId, alice.publicId)).toMatchObject({ id: alice.id });
  });

  it("search ranks by cosine and pushes ACL down before ranking", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const { authority, ctx } = await spaceReader(db, f);
    const alice = await person(db, f, "Alice");
    const bob = await person(db, f, "Bob");
    const carol = await person(db, f, "Carol", "restricted");
    const byText = new Map([
      [entityEmbeddingText("Alice", []), unitVector(0)],
      [entityEmbeddingText("Bob", []), unitVector(1)],
      [entityEmbeddingText("Carol", []), unitVector(0, 0.05)],
      // Slightly off Alice so restricted Carol is the true nearest neighbor.
      ["query: alice", unitVector(0, 0.04)],
    ]);
    const embeddings = fakeEmbeddings(profileId, byText);
    const service = indexService(db, embeddings, authority);
    const searcher = searchService(db, embeddings, authority);
    for (const e of [alice, bob, carol]) {
      await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: e.id });
    }

    const result = await searcher.search({ query: "query: alice", mode: "semantic", limit: 10 }, ctx);
    expect(result.degraded).toEqual([]);
    // Carol is the nearest vector but restricted: excluded before ranking.
    expect(result.hits.map((h) => h.publicId)).toEqual([alice.publicId, bob.publicId]);
    expect(result.hits[0]!.score).toBeGreaterThan(result.hits[1]!.score);
    expect(result.hits[0]!.kind).toBe("entity");

    await grantAcl(db, {
      orgId: f.orgId, namespaceId: f.namespaceId, resourceType: "entity",
      resourceId: carol.id, userId: f.userId, effect: "allow",
    });
    const granted = await searcher.search({ query: "query: alice", mode: "semantic", limit: 10 }, ctx);
    expect(granted.hits.map((h) => h.publicId)).toEqual([carol.publicId, alice.publicId, bob.publicId]);
  });

  it("read hits with a moved version or changed content hash are excluded and degrade", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const { authority, ctx } = await spaceReader(db, f);
    const alice = await person(db, f, "Alice");
    const byText = new Map([
      [entityEmbeddingText("Alice", []), unitVector(0)],
      [entityEmbeddingText("Alice", ["ali"]), unitVector(0)],
      ["query: alice", unitVector(0)],
    ]);
    const embeddings = fakeEmbeddings(profileId, byText);
    const service = indexService(db, embeddings, authority);
    const searcher = searchService(db, embeddings, authority);
    await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id });

    // Alias writes do not bump the entity version: the hash check must catch them.
    await seedAlias(db, f, alice, "Ali");
    const aliasDrift = await searcher.search({ query: "query: alice", mode: "semantic", limit: 10 }, ctx);
    expect(aliasDrift.hits).toEqual([]);
    expect(aliasDrift.degraded).toContain("index_stale_fallback");

    await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id });
    expect((await searcher.search({ query: "query: alice", mode: "semantic", limit: 10 }, ctx)).hits).toHaveLength(1);

    await sql`
      update entities set canonical_name = 'Alice Renamed', version = version + 1 where id = ${alice.id}
    `.execute(db);
    const versionDrift = await searcher.search({ query: "query: alice", mode: "semantic", limit: 10 }, ctx);
    expect(versionDrift.hits).toEqual([]);
    expect(versionDrift.degraded).toContain("index_stale_fallback");
  });

  it("rejects forged, missing and cross-namespace read contexts with 403", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const other = await createBoundGraph(db, { orgId: f.orgId });
    const profileId = await embeddingProfile(db, f.orgId);
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, fakeEmbeddings(profileId, new Map()), authority);
    const params = { query: "anything", mode: "semantic" as const, limit: 10 };
    const expect403 = (error: unknown): boolean =>
      error instanceof AppError &&
      error.code === "permission_denied" &&
      error.status === 403 &&
      error.message === "graph_read_context_invalid";

    await expect(service.search(params, { ...ctx } as typeof ctx)).rejects.toSatisfy(expect403);
    await expect(service.search(params, undefined as never)).rejects.toSatisfy(expect403);
    // A context for a namespace the caller cannot read is never issued: the
    // authority fails closed with 403 before any search can run.
    await expect(
      authority.issue({
        caller: { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0 },
        namespaceId: other.namespaceId,
        resourceTypes: ["space", "entity"],
      }),
    ).rejects.toMatchObject({ code: "permission_denied", status: 403 });
  });

  it("clamps non-finite limits and rejects empty queries and invalid cursors", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const { authority, ctx } = await spaceReader(db, f);
    const service = searchService(db, fakeEmbeddings(profileId, new Map([["q", unitVector(0)]])), authority);
    // Non-finite limits fall back to the default instead of reaching SQL.
    expect((await service.search({ query: "q", limit: Number.NaN }, ctx)).hits).toEqual([]);
    expect((await service.search({ query: "q", limit: Number.POSITIVE_INFINITY }, ctx)).hits).toEqual([]);
    await expect(service.search({ query: "  ", limit: 10 }, ctx)).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
    await expect(service.search({ query: "q", limit: 10, cursor: "bad" }, ctx)).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "invalid_cursor",
    });
  });

  it("enqueuer dedupes per version; consumers submit entity and endpoint jobs", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const enqueuer = createGraphIndexEnqueuer(db);
    const target = { orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity" as const, targetId: 42 };
    const first = await enqueuer.submit({ ...target, version: 1 });
    const again = await enqueuer.submit({ ...target, version: 1 });
    const bumped = await enqueuer.submit({ ...target, version: 2 });
    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(bumped.created).toBe(true);
    const jobs = await sql<{ queue: string; job_type: string }>`
      select queue, job_type from jobs where namespace_id = ${f.namespaceId} and queue = ${GRAPH_INDEX_QUEUE}
    `.execute(db);
    expect(jobs.rows).toHaveLength(2);
    expect(jobs.rows[0]!.job_type).toBe(GRAPH_INDEX_JOB_TYPE);

    // Consumer wiring: entity events submit the aggregate version; relation
    // events submit the relation plus both endpoints; a disabled gate submits nothing.
    const submitted: Array<{ targetType: string; targetId: number; version: number }> = [];
    const registry = new ConsumerRegistry();
    registerGraphIndexConsumers(registry, {
      enqueue: {
        submit: async (input) => {
          submitted.push({ targetType: input.targetType, targetId: input.targetId, version: input.version });
          return { created: true };
        },
      },
      relations: {
        relationEndpoints: async () => ({ subjectId: 7, objectId: 8 }),
      },
    });
    const envelope = (eventType: string, payload: Record<string, unknown>): EventEnvelope => ({
      event_id: shortId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: eventType.startsWith("relation") ? "relation" : "entity",
      aggregate_id: "42",
      aggregate_version: 5,
      org_id: String(f.orgId),
      namespace_id: String(f.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: shortId(),
      payload,
    });
    for (const consumer of registry.consumersFor("entity.updated")) {
      await consumer.handler(envelope("entity.updated", { entity_id: "42" }));
    }
    for (const consumer of registry.consumersFor("relation.created")) {
      await consumer.handler(envelope("relation.created", { relation_id: "9" }));
    }
    expect(submitted).toEqual([
      { targetType: "entity", targetId: 42, version: 5 },
      { targetType: "relation", targetId: 9, version: 5 },
      { targetType: "entity", targetId: 7, version: 5 },
      { targetType: "entity", targetId: 8, version: 5 },
    ]);

    const gated = new ConsumerRegistry();
    const gatedSubmitted: number[] = [];
    registerGraphIndexConsumers(gated, {
      enqueue: {
        submit: async (input) => {
          gatedSubmitted.push(input.targetId);
          return { created: true };
        },
      },
      relations: { relationEndpoints: async () => ({ subjectId: 7, objectId: 8 }) },
      gate: {
        isEnabled: async () => false,
        isAnyEnabled: async () => false,
        requireEnabled: async () => undefined,
      },
    });
    for (const consumer of gated.consumersFor("entity.updated")) {
      await consumer.handler(envelope("entity.updated", { entity_id: "42" }));
    }
    expect(gatedSubmitted).toEqual([]);
  });

  it("entity/relation create, update and writer publish/deprecate emit outbox events in the same transaction", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, relations } = writeServices(db);
    const writer = createGraphPublicationWriter(db);

    const alice = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: f.userId, status: "published",
    });
    let events = await outboxEvents(db, f.namespaceId, "entity.created");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      aggregate_type: "entity",
      aggregate_id: String(alice.id),
      payload: { entity_id: String(alice.id) },
    });

    // Natural-key dedupe hits must not emit a second created event.
    await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: f.userId, status: "published",
    });
    expect(await outboxEvents(db, f.namespaceId, "entity.created")).toHaveLength(1);

    const updated = await entities.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, name: "Alice II",
    });
    events = await outboxEvents(db, f.namespaceId, "entity.updated");
    expect(events).toHaveLength(1);
    expect(events[0]!.aggregate_version).toBe(String(updated.version));

    const bob = await person(db, f, "Bob");
    const relation = await relations.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id, objectId: bob.id,
      relationType: "RELATED_TO", createdBy: f.userId, status: "published",
    });
    events = await outboxEvents(db, f.namespaceId, "relation.created");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ aggregate_type: "relation", aggregate_id: String(relation.id) });
    const relUpdated = await relations.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: relation.publicId, properties: { since: 2026 },
    });
    events = await outboxEvents(db, f.namespaceId, "relation.updated");
    expect(events).toHaveLength(1);
    expect(events[0]!.aggregate_version).toBe(String(relUpdated.version));

    // Writer publish: insert emits created; promoting a draft emits updated.
    const classRow = await sql<{ class_id: string }>`
      select class_id from entities where id = ${alice.id}
    `.execute(db);
    const classId = Number(classRow.rows[0]!.class_id);
    const published = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", createdBy: f.userId,
      payload: { class_id: classId, name: "Writer Wendy", properties: { name: "Writer Wendy" } }, confidence: null,
    });
    if (published.status !== "published") throw new Error(`entity publish failed: ${JSON.stringify(published)}`);
    const createdEvents = await outboxEvents(db, f.namespaceId, "entity.created");
    expect(createdEvents.map((e) => e.aggregate_id)).toContain(String(published.targetId));

    const draft = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Draft Dana",
      properties: { name: "Draft Dana" }, createdBy: f.userId, // default status: proposed
    });
    const promoted = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity", createdBy: f.userId,
      payload: { class_id: classId, name: "Draft Dana", properties: {} }, confidence: null,
    });
    expect(promoted.status).toBe("published");
    if (promoted.status !== "published") throw new Error("unreachable");
    expect(promoted.version).toBe(draft.version + 1);
    const promoteEvents = await outboxEvents(db, f.namespaceId, "entity.updated");
    expect(promoteEvents.map((e) => e.aggregate_id)).toContain(String(draft.id));

    // Writer relation publish auto-publishes missing endpoints in the same tx.
    const typeRow = await sql<{ relation_type_id: string }>`
      select relation_type_id from relations where id = ${relation.id}
    `.execute(db);
    const relPublished = await writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation", createdBy: f.userId,
      payload: {
        type_id: Number(typeRow.rows[0]!.relation_type_id),
        subject_name: "Edge Subject", object_name: "Edge Object",
        subject_tag_id: classId, object_tag_id: classId,
      },
      confidence: null,
    });
    if (relPublished.status !== "published") throw new Error(`relation publish failed: ${JSON.stringify(relPublished)}`);
    const edgeEvents = await outboxEvents(db, f.namespaceId);
    const edgeCreated = edgeEvents.filter(
      (e) => e.event_type === "entity.created" && e.payload.entity_id !== String(alice.id),
    );
    expect(edgeCreated.length).toBeGreaterThanOrEqual(3); // Wendy + two endpoints
    expect(edgeEvents.some((e) => e.event_type === "relation.created" && e.aggregate_id === String(relPublished.targetId))).toBe(true);

    // Deprecate bumps version, emits updated, and is idempotent.
    const beforeDeprecate = (await outboxEvents(db, f.namespaceId, "entity.updated")).length;
    const deprecated = await writer.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity",
      targetPublicId: bob.publicId, actorId: f.userId, reason: "retire",
    });
    expect(deprecated!.version).toBe(bob.version + 1);
    const afterFirst = await outboxEvents(db, f.namespaceId, "entity.updated");
    expect(afterFirst).toHaveLength(beforeDeprecate + 1);
    expect(afterFirst[afterFirst.length - 1]).toMatchObject({
      aggregate_id: String(bob.id),
      aggregate_version: String(bob.version + 1),
    });
    await writer.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity",
      targetPublicId: bob.publicId, actorId: f.userId, reason: "retire again",
    });
    expect(await outboxEvents(db, f.namespaceId, "entity.updated")).toHaveLength(beforeDeprecate + 1);

    const relDeprecated = await writer.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation",
      targetPublicId: relation.publicId, actorId: f.userId, reason: "retire",
    });
    expect(relDeprecated!.version).toBe(relUpdated.version + 1);
    const relUpdatedEvents = await outboxEvents(db, f.namespaceId, "relation.updated");
    expect(relUpdatedEvents[relUpdatedEvents.length - 1]).toMatchObject({
      aggregate_id: String(relation.id),
      aggregate_version: String(relUpdated.version + 1),
    });
  });

  it("merge emits relation/fact/event updates; revert restores them and notifies alias owners", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = writeServices(db);
    const alice = await person(db, f, "Alice");
    const alicia = await person(db, f, "Alicia");
    const bob = await person(db, f, "Bob");
    const relation = await seedRelation(db, f, alicia, bob);
    const fact = await seedFact(db, f, alicia, "title", "engineer");
    const event = await seedEvent(db, f, alicia);
    await seedAlias(db, f, alicia, "Ali");

    const result = await operations.merge({
      orgId: f.orgId, namespaceId: f.namespaceId,
      canonicalPublicId: alice.publicId, mergedPublicId: alicia.publicId,
      actorId: f.userId, reason: "same", idempotencyKey: `merge-${shortId()}`,
    });
    const events = await outboxEvents(db, f.namespaceId);
    expect(events.some((e) => e.event_type === "relation.updated" && e.aggregate_id === String(relation.id))).toBe(true);
    expect(events.some((e) => e.event_type === "fact.updated" && e.aggregate_id === String(fact.id))).toBe(true);
    expect(events.some((e) => e.event_type === "event.updated" && e.aggregate_id === String(event.id))).toBe(true);
    const factRow = await sql<{ version: number }>`select version from facts where id = ${fact.id}`.execute(db);
    expect(factRow.rows[0]!.version).toBe(2);
    const eventRow = await sql<{ version: number }>`select version from events where id = ${event.id}`.execute(db);
    expect(eventRow.rows[0]!.version).toBe(2);

    const beforeRevert = (await outboxEvents(db, f.namespaceId)).length;
    await operations.revert({
      operationPublicId: result.operationPublicId, actorId: f.userId,
      reason: "undo", idempotencyKey: `revert-${shortId()}`,
    });
    const revertEvents = (await outboxEvents(db, f.namespaceId)).slice(beforeRevert);
    expect(revertEvents.some((e) => e.event_type === "relation.updated" && e.aggregate_id === String(relation.id))).toBe(true);
    expect(revertEvents.some((e) => e.event_type === "fact.updated" && e.aggregate_id === String(fact.id))).toBe(true);
    expect(revertEvents.some((e) => e.event_type === "event.updated" && e.aggregate_id === String(event.id))).toBe(true);
    // The canonical entity only lost/gained aliases (no version bump of its
    // own): revert must still notify it so the index refreshes.
    expect(revertEvents.some((e) => e.event_type === "entity.updated" && e.aggregate_id === String(alice.id))).toBe(true);
    // The restored merged entity is live again with its pre-merge content.
    const restored = await entities.get(f.orgId, alicia.publicId);
    expect(restored.mergedInto).toBeNull();
  });

  it("a running job never suppresses a new generation; queued jobs still dedupe", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const enqueuer = createGraphIndexEnqueuer(db);
    const input = { orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity" as const, targetId: 42, version: 3 };
    const base = `graph-index:${f.namespaceId}:entity:42:v3`;
    expect((await enqueuer.submit(input)).created).toBe(true);
    // Queued jobs dedupe: they read authoritative state when they run.
    expect((await enqueuer.submit(input)).created).toBe(false);
    await sql`
      update jobs set status = 'running'
      where queue = ${GRAPH_INDEX_QUEUE} and idempotency_key = ${base}
    `.execute(db);
    // A change arriving mid-run must enqueue a follow-up (alias-only: same version).
    expect((await enqueuer.submit(input)).created).toBe(true);
    expect((await enqueuer.submit(input)).created).toBe(false); // #2 is pending again
    const keys = await sql<{ idempotency_key: string }>`
      select idempotency_key from jobs
      where queue = ${GRAPH_INDEX_QUEUE} and namespace_id = ${f.namespaceId} order by id
    `.execute(db);
    expect(keys.rows.map((r) => r.idempotency_key)).toEqual([base, `${base}#2`]);
    await sql`
      update jobs set status = 'succeeded'
      where queue = ${GRAPH_INDEX_QUEUE} and namespace_id = ${f.namespaceId}
    `.execute(db);
    expect((await enqueuer.submit(input)).created).toBe(true); // terminal → #3
  });

  it("mid-embed drift skips the stale write; the follow-up job indexes the new content", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const alice = await person(db, f, "Alice");
    const vectors = new PostgresGraphSearchRepository(db);
    let driftOnce = false;
    const embeddings: GraphIndexEmbeddingSource = {
      primaryProfile: async () => ({ id: profileId, dimensions: 1024 }),
      embed: async ({ texts }) => {
        if (!driftOnce) {
          driftOnce = true;
          // Alias-only change mid-embed: version stays, content hash moves.
          await seedAlias(db, f, alice, "Ali");
        }
        return { vectors: texts.map(() => unitVector(0)), failedIndices: [] };
      },
    };
    const service = indexService(db, embeddings);
    const scope = { orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id };
    const target = { orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity" as const, targetId: alice.id };
    const version = alice.version;
    const enqueuer = createGraphIndexEnqueuer(db);
    await enqueuer.submit({ ...target, version });
    const base = `graph-index:${f.namespaceId}:entity:${alice.id}:v${version}`;
    await sql`
      update jobs set status = 'running'
      where queue = ${GRAPH_INDEX_QUEUE} and idempotency_key = ${base}
    `.execute(db);

    // J1 embedded the pre-alias snapshot; the re-read detects the drift.
    expect((await service.indexEntity(scope)).status).toBe("skipped");
    expect(await vectorRow(db, f.namespaceId, alice.id)).toBeUndefined();
    // The alias change event submits the SAME version while J1 is running.
    expect((await enqueuer.submit({ ...target, version })).created).toBe(true);
    // J2 re-reads authoritative state and indexes the aliased content.
    expect((await service.indexEntity(scope)).status).toBe("indexed");
    const row = await vectorRow(db, f.namespaceId, alice.id);
    expect(row!.target_version).toBe(version);
    expect(row!.status).toBe("active");
    // vector() re-verifies version AND content hash against the live entity.
    expect(await vectors.vector(alice.id)).toEqual(unitVector(0));
  });

  it("embedding failures degrade search and skip indexing without touching the row", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const { authority, ctx } = await spaceReader(db, f);
    const alice = await person(db, f, "Alice");
    const failing: GraphIndexEmbeddingSource = {
      primaryProfile: async () => ({ id: profileId, dimensions: 1024 }),
      embed: async () => ({ vectors: [null], failedIndices: [0] }),
    };
    const service = indexService(db, failing, authority);
    const searcher = searchService(db, failing, authority);
    expect(
      (await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id })).status,
    ).toBe("skipped");
    expect(await vectorRow(db, f.namespaceId, alice.id)).toBeUndefined();
    const result = await searcher.search({ query: "alice", mode: "semantic", limit: 10 }, ctx);
    expect(result.hits).toEqual([]);
    expect(result.degraded).toContain("embedding_failed");
  });

  it("blocking pairs union vector neighbors; the resolution lookup verifies version and hash", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const alpha = await person(db, f, "Alpha");
    const beta = await person(db, f, "Beta");
    const vectors = new PostgresGraphSearchRepository(db);
    const resolutions = new PostgresResolutionRepository(db);
    const base = {
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity" as const,
      targetPublicId: "", modelProfileId: profileId,
    };
    await vectors.upsert({
      ...base, targetId: alpha.id, targetPublicId: alpha.publicId,
      targetVersion: alpha.version, contentHash: "h-alpha", embedding: unitVector(0),
    });
    await vectors.upsert({
      ...base, targetId: beta.id, targetPublicId: beta.publicId,
      targetVersion: beta.version, contentHash: "h-beta", embedding: unitVector(0, 0.1),
    });

    // No name/alias/property overlap: only the vector branch can pair them.
    const pairs = await resolutions.listBlockingPairs(f.orgId, f.namespaceId);
    expect(pairs).toContainEqual({ entityA: Math.min(alpha.id, beta.id), entityB: Math.max(alpha.id, beta.id) });
    const scoped = await resolutions.listBlockingPairs(f.orgId, f.namespaceId, alpha.id);
    expect(scoped).toContainEqual({ entityA: Math.min(alpha.id, beta.id), entityB: Math.max(alpha.id, beta.id) });

    // Below threshold: the pair disappears.
    await vectors.upsert({
      ...base, targetId: beta.id, targetPublicId: beta.publicId,
      targetVersion: beta.version, contentHash: "h-beta", embedding: unitVector(5),
    });
    expect(await resolutions.listBlockingPairs(f.orgId, f.namespaceId)).not.toContainEqual({
      entityA: Math.min(alpha.id, beta.id), entityB: Math.max(alpha.id, beta.id),
    });

    // The layer-4 lookup only returns vectors matching version AND content hash.
    const hashOf = async (entityId: number) => {
      const row = await sql<{
        canonical_name: string; normalized_name: string; class_id: string;
        class_key: string | null; properties: Record<string, unknown>; version: number;
      }>`
        select canonical_name, normalized_name, class_id, class_key, properties, version
        from entities where id = ${entityId}
      `.execute(db);
      const r = row.rows[0]!;
      const aliases = await sql<{ normalized_alias: string }>`
        select normalized_alias from entity_aliases where entity_id = ${entityId}
      `.execute(db);
      return {
        hash: entityContentHash({
          canonicalName: r.canonical_name, normalizedName: r.normalized_name,
          classId: Number(r.class_id), classKey: r.class_key, properties: r.properties,
          aliases: aliases.rows.map((a) => a.normalized_alias),
        }),
        version: r.version,
      };
    };
    const alphaState = await hashOf(alpha.id);
    await vectors.upsert({
      ...base, targetId: alpha.id, targetPublicId: alpha.publicId,
      targetVersion: alphaState.version, contentHash: alphaState.hash, embedding: unitVector(0),
    });
    expect(await vectors.vector(alpha.id)).toEqual(unitVector(0));
    await sql`update entities set version = version + 1 where id = ${alpha.id}`.execute(db);
    expect(await vectors.vector(alpha.id)).toBeUndefined();
    await sql`update entities set version = version - 1 where id = ${alpha.id}`.execute(db);
    await seedAlias(db, f, alpha, "Al");
    expect(await vectors.vector(alpha.id)).toBeUndefined();
  });

  // Keep this last: it drops the vectors table for the whole file schema.
  it("without the vectors table search degrades and index jobs no-op", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const profileId = await embeddingProfile(db, f.orgId);
    const { authority, ctx } = await spaceReader(db, f);
    const alice = await person(db, f, "Alice");
    const service = indexService(db, fakeEmbeddings(profileId, new Map()), authority);
    const searcher = searchService(db, fakeEmbeddings(profileId, new Map()), authority);
    await sql`drop table graph_search_vectors`.execute(db);

    const result = await searcher.search({ query: "alice", mode: "semantic", limit: 10 }, ctx);
    expect(result.hits).toEqual([]);
    expect(result.degraded).toContain("vector_unavailable");
    // Keyword search reads authoritative tables and keeps working without vectors.
    const keyword = await searcher.search({ query: "alice", limit: 10 }, ctx);
    expect(keyword.hits.map((hit) => hit.publicId)).toContain(alice.publicId);
    expect(keyword.degraded).toEqual([]);
    const indexed = await service.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id });
    expect(indexed.status).toBe("skipped");
    expect(await new PostgresGraphSearchRepository(db).vector(alice.id)).toBeUndefined();
    // Blocking still works through the lexical branches: an alias pairs Bob
    // with Alice even though no vector branch exists.
    const bob = await person(db, f, "Bob");
    await seedAlias(db, f, bob, "Alice");
    const pairs = await new PostgresResolutionRepository(db).listBlockingPairs(f.orgId, f.namespaceId);
    expect(pairs).toContainEqual({ entityA: Math.min(alice.id, bob.id), entityB: Math.max(alice.id, bob.id) });
  });
});
