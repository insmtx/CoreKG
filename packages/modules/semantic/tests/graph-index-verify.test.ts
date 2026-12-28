import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { recordGraphIndexVerify, type Db } from "@corekg/framework";
import { EntityService } from "../src/application/entity-service.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import {
  GraphIndexService,
  type GraphIndexEmbeddingSource,
} from "../src/application/graph-index-service.js";
import {
  GraphIndexVerifyService,
  GRAPH_INDEX_VERIFY_JOB_TYPE,
  rebuildGraphIndex,
} from "../src/application/graph-index-verify.js";
import { createGraphIndexEnqueuer, GRAPH_INDEX_QUEUE } from "../src/application/graph-index-enqueuer.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresRelationRepository } from "../src/infrastructure/postgres-relation.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresGraphSearchRepository } from "../src/infrastructure/postgres-graph-search.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { dbAuthority } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph, type BoundGraphFixture } from "./support/fixtures.js";
import { seedEvent, seedFact, seedRelation } from "./support/operation-seeds.js";

const shortId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

function unitVector(index: number): number[] {
  const v = new Array<number>(1024).fill(0);
  v[index % 1024] = 1;
  return v;
}

function fakeEmbeddings(profileId: number | undefined): GraphIndexEmbeddingSource {
  return {
    async primaryProfile() {
      return profileId === undefined ? undefined : { id: profileId, dimensions: 1024 };
    },
    async embed({ texts }) {
      return { vectors: texts.map(() => unitVector(1)), failedIndices: [] };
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

function repos(db: Db) {
  return {
    entities: new PostgresEntityRepository(db),
    relations: new PostgresRelationRepository(db),
    facts: new PostgresFactRepository(db),
    events: new PostgresEventRepository(db),
  };
}

async function person(db: Db, f: BoundGraphFixture, name: string) {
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
  });
}

/** Five live targets (2 entities + relation + fact + event) and one indexed entity. */
async function seedWorld(db: Db) {
  const f = await createBoundGraph(db);
  const alice = await person(db, f, "Verify Alice");
  const bob = await person(db, f, "Verify Bob");
  const relation = await seedRelation(db, f, alice, bob);
  const fact = await seedFact(db, f, alice, "title", "engineer");
  const event = await seedEvent(db, f, alice);
  const profileId = await embeddingProfile(db, f.orgId);
  const embeddings = fakeEmbeddings(profileId);
  const indexer = new GraphIndexService({
    ...repos(db),
    vectors: new PostgresGraphSearchRepository(db),
    embeddings,
  });
  await indexer.indexEntity({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: alice.id });
  return { f, alice, bob, relation, fact, event, profileId, embeddings, indexer };
}

function verifyService(db: Db, embeddings: GraphIndexEmbeddingSource) {
  return new GraphIndexVerifyService({
    repos: repos(db),
    vectors: new PostgresGraphSearchRepository(db),
    embeddings,
    enqueue: createGraphIndexEnqueuer(db),
  });
}

async function indexJobs(db: Db, namespaceId: number) {
  const rows = await sql<{ job_type: string; payload: Record<string, unknown> }>`
    select job_type, payload from jobs
    where namespace_id = ${namespaceId} and queue = ${GRAPH_INDEX_QUEUE}
    order by id
  `.execute(db);
  return rows.rows;
}

describeDb("graph index verify (task 3.3)", () => {
  const getDb = useTestDb();

  it("classifies ok/missing/orphan and enqueues repair jobs", async () => {
    const db = getDb();
    const { f, embeddings, profileId } = await seedWorld(db);
    // Orphan projection: target row does not exist.
    await sql`
      insert into graph_search_vectors (
        org_id, namespace_id, target_type, target_id, target_public_id,
        target_version, content_hash, model_profile_id, embedding, status, indexed_at, updated_at
      ) values (
        ${f.orgId}, ${f.namespaceId}, 'entity', 99999999, 'orphan',
        1, 'hash', ${profileId}, ${JSON.stringify(unitVector(9))}::vector, 'active', now(), now()
      )
    `.execute(db);
    const service = verifyService(db, embeddings);
    const summary = await service.verify({ orgId: f.orgId, namespaceId: f.namespaceId });
    expect(summary).toMatchObject({
      scanned: 6,
      ok: 1,
      stale: 0,
      missing: 4,
      orphan: 1,
      repaired: 5,
      nextCursor: null,
    });
    const jobs = await indexJobs(db, f.namespaceId);
    expect(jobs).toHaveLength(5);
    expect(jobs.every((job) => job.job_type === "graph.index.target")).toBe(true);
    const kinds = jobs.map((job) => job.payload.targetType).sort();
    expect(kinds).toEqual(["entity", "event", "fact", "relation", "entity"].sort());

    // Running the repair jobs converges the index; a second verify is clean.
    const indexer = new GraphIndexService({
      ...repos(db),
      vectors: new PostgresGraphSearchRepository(db),
      embeddings,
    });
    for (const job of jobs) {
      await indexer.indexTarget({
        orgId: f.orgId,
        namespaceId: f.namespaceId,
        targetType: job.payload.targetType as "entity" | "relation" | "fact" | "event",
        targetId: job.payload.targetId as number,
      });
    }
    const after = await service.verify({ orgId: f.orgId, namespaceId: f.namespaceId });
    expect(after).toMatchObject({ scanned: 5, ok: 5, stale: 0, missing: 0, orphan: 0, repaired: 0, nextCursor: null });
  });

  it("detects hash/version drift as stale and repairs it", async () => {
    const db = getDb();
    const { f, alice, embeddings } = await seedWorld(db);
    await sql`update entities set canonical_name = 'Verify Alice Drifted' where id = ${alice.id}`.execute(db);
    const service = verifyService(db, embeddings);
    const summary = await service.verify({ orgId: f.orgId, namespaceId: f.namespaceId });
    expect(summary.stale).toBe(1);
    expect(summary.missing).toBe(4);
    expect(summary.repaired).toBe(5);
    const jobs = await indexJobs(db, f.namespaceId);
    expect(jobs.some((job) => job.payload.targetType === "entity" && job.payload.targetId === alice.id)).toBe(true);
  });

  it("continues across batches with a keyset cursor until exhausted", async () => {
    const db = getDb();
    const { f, embeddings } = await seedWorld(db);
    const service = verifyService(db, embeddings);
    let cursor: string | undefined;
    let scanned = 0;
    let repaired = 0;
    let runs = 0;
    do {
      const summary = await service.verify({
        orgId: f.orgId,
        namespaceId: f.namespaceId,
        batchSize: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      scanned += summary.scanned;
      repaired += summary.repaired;
      runs += 1;
      cursor = summary.nextCursor ?? undefined;
      expect(runs).toBeLessThan(10);
    } while (cursor !== undefined);
    expect(scanned).toBe(5);
    expect(repaired).toBe(4);
    expect(runs).toBeGreaterThanOrEqual(3);
    await expect(
      service.verify({ orgId: f.orgId, namespaceId: f.namespaceId, cursor: "bogus:cursor" }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("skips missing classification when the org has no embedding profile", async () => {
    const db = getDb();
    const { f } = await seedWorld(db);
    const service = verifyService(db, fakeEmbeddings(undefined));
    const summary = await service.verify({ orgId: f.orgId, namespaceId: f.namespaceId });
    expect(summary.missing).toBe(0);
    expect(summary.repaired).toBe(0);
    expect(summary.scanned).toBe(5);
  });

  it("rejects a partial scope instead of falling through to a global scan", async () => {
    const db = getDb();
    const service = verifyService(db, fakeEmbeddings(undefined));
    await expect(service.verify({ orgId: 1 })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
    await expect(service.verify({ namespaceId: 1 })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
  });

  it("rebuild enqueues every live target in the namespace", async () => {
    const db = getDb();
    const { f } = await seedWorld(db);
    const result = await rebuildGraphIndex(
      { repos: repos(db), vectors: new PostgresGraphSearchRepository(db), enqueuer: createGraphIndexEnqueuer(db) },
      { orgId: f.orgId, namespaceId: f.namespaceId },
    );
    expect(result.enqueued).toBe(5);
    const jobs = await indexJobs(db, f.namespaceId);
    expect(jobs).toHaveLength(5);
    const kinds = new Set(jobs.map((job) => job.payload.targetType));
    expect(kinds).toEqual(new Set(["entity", "relation", "fact", "event"]));
  });

  it("exposes the verify job type and records telemetry without an active SDK", () => {
    expect(GRAPH_INDEX_VERIFY_JOB_TYPE).toBe("graph.index.verify");
    expect(() =>
      recordGraphIndexVerify({
        ok: true,
        durationMs: 12,
        scanned: 5,
        stale: 1,
        missing: 2,
        orphan: 1,
        repaired: 4,
      }),
    ).not.toThrow();
  });
});
