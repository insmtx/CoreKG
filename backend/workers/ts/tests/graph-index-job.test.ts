import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConsumerRegistry, createDb, destroyDb, runMigrations, type Db, type Job } from "@corekg/framework";
import { GRAPH_INDEX_JOB_TYPE, GRAPH_INDEX_QUEUE, GRAPH_INDEX_VERIFY_JOB_TYPE } from "@corekg/semantic";
import { createWorkerComponents, type WorkerComponents } from "../src/handlers.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `worker_graph_index_test_${randomBytes(4).toString("hex")}`;
const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Index jobs are derived projections: permanent misses must not burn retries. */
describe.skipIf(url === undefined)("worker graph index job", () => {
  let db: Db;
  let components: WorkerComponents;
  let orgId: number;
  let namespaceId: number;

  beforeAll(async () => {
    const admin = createDb(url!);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url!);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(import.meta.dirname, "../../../../database/migrations"));
    components = createWorkerComponents(db, {});
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${id()}, ${`org ${id()}`}) returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${id()}, ${orgId}, ${id()}) returning id
    `.execute(db);
    namespaceId = Number(ns.rows[0]!.id);
  });

  afterAll(async () => {
    if (components !== undefined) await components.close();
    if (db !== undefined) await destroyDb(db);
    if (url === undefined) return;
    const admin = createDb(url);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("treats a missing entity as a permanent no-op, not a retryable error", async () => {
    const handler = components.handlers[GRAPH_INDEX_JOB_TYPE]!;
    const job = { orgId, namespaceId, payload: { entityId: 999_999 } } as Job;
    await expect(handler(job)).resolves.toBeUndefined();
  });

  it("accepts generic target payloads for every kind", async () => {
    const handler = components.handlers[GRAPH_INDEX_JOB_TYPE]!;
    for (const targetType of ["entity", "relation", "fact", "event"] as const) {
      const job = { orgId, namespaceId, payload: { targetType, targetId: 999_999, version: 1 } } as Job;
      await expect(handler(job)).resolves.toBeUndefined();
    }
    await expect(
      handler({ orgId, namespaceId, payload: { targetType: "bogus", targetId: 1 } } as Job),
    ).rejects.toThrow("target_type_invalid");
    await expect(
      handler({ orgId, namespaceId, payload: { targetType: "fact" } } as Job),
    ).rejects.toThrow("target_id_required");
  });

  it("rejects malformed payloads so the queue can retry them", async () => {
    const handler = components.handlers[GRAPH_INDEX_JOB_TYPE]!;
    await expect(handler({ orgId, namespaceId, payload: {} } as Job)).rejects.toThrow("entity_id_required");
    await expect(
      handler({ orgId: 0, namespaceId, payload: { entityId: 1 } } as Job),
    ).rejects.toThrow("org_id_and_namespace_id_required");
  });

  it("verify handler submits a continuation job when the batch is full", async () => {
    const vectors = await sql<{ present: boolean }>`
      select to_regclass('graph_search_vectors') is not null as present
    `.execute(db);
    if (!vectors.rows[0]!.present) return; // pgvector is optional
    const provider = await sql<{ id: string }>`
      insert into model_providers (public_id, org_id, name, base_url)
      values (${id()}, ${orgId}, ${`prov-${id()}`}, 'http://embed.test') returning id
    `.execute(db);
    const profile = await sql<{ id: string }>`
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions, is_primary)
      values (${id()}, ${orgId}, ${Number(provider.rows[0]!.id)}, 'embedding', 'embed-test', 1024, true)
      returning id
    `.execute(db);
    const embedding = new Array<number>(1024).fill(0);
    embedding[0] = 1;
    // One orphan projection is enough to fill a batch of 1.
    await sql`
      insert into graph_search_vectors (
        org_id, namespace_id, target_type, target_id, target_public_id,
        target_version, content_hash, model_profile_id, embedding, status, indexed_at, updated_at
      ) values (
        ${orgId}, ${namespaceId}, 'entity', 999_999, 'orphan',
        1, 'hash', ${Number(profile.rows[0]!.id)}, ${JSON.stringify(embedding)}::vector, 'active', now(), now()
      )
    `.execute(db);
    const handler = components.handlers[GRAPH_INDEX_VERIFY_JOB_TYPE]!;
    await handler({ orgId, namespaceId, payload: { orgId, namespaceId, batchSize: 1 } } as Job);
    const continuation = await sql<{ payload: Record<string, unknown>; idempotency_key: string }>`
      select payload, idempotency_key from jobs
      where queue = ${GRAPH_INDEX_QUEUE} and job_type = ${GRAPH_INDEX_VERIFY_JOB_TYPE}
        and namespace_id = ${namespaceId}
    `.execute(db);
    expect(continuation.rows).toHaveLength(1);
    expect(continuation.rows[0]!.payload).toMatchObject({ cursor: "entity:999999", batchSize: 1 });
    expect(continuation.rows[0]!.idempotency_key).toContain("entity:999999");
    // The continuation finishes the scan without submitting another job.
    await handler({
      orgId,
      namespaceId,
      payload: { orgId, namespaceId, batchSize: 1, cursor: "entity:999999" },
    } as Job);
    const after = await sql<{ count: string }>`
      select count(*)::text as count from jobs
      where queue = ${GRAPH_INDEX_QUEUE} and job_type = ${GRAPH_INDEX_VERIFY_JOB_TYPE}
        and namespace_id = ${namespaceId}
    `.execute(db);
    expect(after.rows[0]!.count).toBe("1");
  });

  it("registers graph-index consumers for all four object lifecycles", () => {
    const registry = new ConsumerRegistry();
    components.registerConsumers(registry);
    for (const eventType of [
      "entity.created",
      "entity.updated",
      "entity.merged",
      "entity.deleted",
      "relation.created",
      "relation.updated",
      "relation.deleted",
      "fact.proposed",
      "fact.published",
      "fact.updated",
      "fact.deprecated",
      "event.created",
      "event.published",
      "event.updated",
      "event.deprecated",
    ]) {
      expect(
        registry.consumersFor(eventType).some((consumer) => consumer.consumer === "graph-index"),
        eventType,
      ).toBe(true);
    }
  });
});
