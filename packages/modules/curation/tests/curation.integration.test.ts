import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { candidateValidationErrorSchema } from "@corekg/contracts";
import { createDb, destroyDb, PostgresOutboxWriter, runMigrations, withTransaction, type Db } from "@corekg/framework";
import { createReviewCandidateStore } from "@corekg/extraction";
import {
  createGraphDirectory,
  createGraphPublicationWriter,
  normalizeEntityName,
  PostgresEovBindingRepository,
} from "@corekg/semantic";
import { CurationService } from "../src/application/curation-service.js";
import { PublishRecordService } from "../src/application/publish-record-service.js";
import { PostgresCurationRepository } from "../src/infrastructure/postgres-curation.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `curation_test_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

let db: Db | undefined;

beforeAll(async () => {
  if (url === undefined) return;
  const admin = createDb(url);
  await sql`create schema ${sql.id(schema)}`.execute(admin);
  await destroyDb(admin);
  const scoped = new URL(url);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  db = createDb(scoped.toString());
  await runMigrations(db, join(import.meta.dirname, "../../../../database/migrations"));
});

afterAll(async () => {
  if (db !== undefined) await destroyDb(db);
  if (url === undefined) return;
  const admin = createDb(url);
  await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
  await destroyDb(admin);
});

function handle(): Db {
  if (db === undefined) throw new Error("TEST_DATABASE_URL is not set");
  return db;
}

async function seed(database: Db) {
  const suffix = id();
  const org = await sql<{ id: string }>`
    insert into organizations (public_id, name) values (${id()}, ${`org ${suffix}`}) returning id
  `.execute(database);
  const orgId = Number(org.rows[0]!.id);
  const user = await sql<{ id: string }>`
    insert into users (public_id, org_id, email)
    values (${id()}, ${orgId}, ${`${suffix}@example.test`}) returning id
  `.execute(database);
  const userId = Number(user.rows[0]!.id);
  const namespace = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name)
    values (${id()}, ${orgId}, ${`namespace ${suffix}`})
    returning id
  `.execute(database);
  const namespaceId = Number(namespace.rows[0]!.id);

  const ontology = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name)
    values (${id()}, 'customer', ${orgId}, ${`graph:${suffix}`}) returning id
  `.execute(database);
  const ontologyId = Number(ontology.rows[0]!.id);
  const person = await sql<{ id: string }>`
    insert into ontology_classes (ontology_id, name) values (${ontologyId}, 'Person') returning id
  `.execute(database);
  const organization = await sql<{ id: string }>`
    insert into ontology_classes (ontology_id, name) values (${ontologyId}, 'Organization') returning id
  `.execute(database);
  const relation = await sql<{ id: string }>`
    insert into ontology_relations (ontology_id, name, subject_class_id, object_class_id)
    values (${ontologyId}, 'EMPLOYED_BY', ${person.rows[0]!.id}, ${organization.rows[0]!.id})
    returning id
  `.execute(database);

  const graphPublicId = id();
  const graph = await sql<{ id: string }>`
    insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, status)
    values (${graphPublicId}, ${orgId}, ${namespaceId}, ${ontologyId}, ${`graph ${suffix}`}, 'active')
    returning id
  `.execute(database);
  const graphId = Number(graph.rows[0]!.id);

  const doc = await sql<{ id: string }>`
    insert into documents (public_id, org_id, namespace_id, title)
    values (${id()}, ${orgId}, ${namespaceId}, 'Doc') returning id
  `.execute(database);
  const documentId = Number(doc.rows[0]!.id);
  const version = await sql<{ id: string }>`
    insert into document_versions (
      public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri, parse_status
    ) values (
      ${id()}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${"b".repeat(64)}, 's3://x', 'parsed'
    ) returning id
  `.execute(database);
  const versionId = Number(version.rows[0]!.id);

  const run = await sql<{ id: string }>`
    insert into extraction_runs (
      public_id, org_id, namespace_id, graph_id, document_id, document_version_id,
      pipeline_version, prompt_version, status
    ) values (
      ${id()}, ${orgId}, ${namespaceId}, ${graphId}, ${documentId}, ${versionId}, 'v1', 'v1', 'succeeded'
    ) returning id
  `.execute(database);
  const runId = Number(run.rows[0]!.id);

  const personClassId = Number(person.rows[0]!.id);
  const orgClassId = Number(organization.rows[0]!.id);
  const relationTypeId = Number(relation.rows[0]!.id);
  const candidates = await sql<{ id: string; public_id: string }>`
    insert into candidates (public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash)
    values
      (${id()}, ${orgId}, ${namespaceId}, ${runId}, 'entity',
        ${JSON.stringify({ class_id: personClassId, name: "Alice", properties: {} })}::jsonb, 'h1'),
      (${id()}, ${orgId}, ${namespaceId}, ${runId}, 'entity',
        ${JSON.stringify({ class_id: orgClassId, name: "Acme", properties: {} })}::jsonb, 'h2'),
      (${id()}, ${orgId}, ${namespaceId}, ${runId}, 'relation',
        ${JSON.stringify({
          type_id: relationTypeId,
          subject_name: "Alice",
          object_name: "Acme",
          subject_tag_id: personClassId,
          object_tag_id: orgClassId,
          properties: {},
        })}::jsonb, 'h3')
    returning id, public_id
  `.execute(database);

  return {
    orgId,
    userId,
    namespaceId: namespaceId,
    graphId,
    graphPublicId,
    personClassId,
    relationTypeId,
    runId,
    candidateIds: candidates.rows.map((row) => row.public_id),
  };
}

function buildService(database: Db) {
  return new CurationService(
    createReviewCandidateStore(database),
    createGraphDirectory(database),
    createGraphPublicationWriter(database),
    new PostgresCurationRepository(database),
  );
}

function buildRecords(database: Db) {
  return new PublishRecordService(
    new PostgresCurationRepository(database),
    createGraphDirectory(database),
  );
}

async function history(database: Db, orgId: number, graphPublicId: string, limit = 20) {
  return (
    await buildRecords(database).list(orgId, graphPublicId, {
      targetType: undefined,
      targetPublicId: undefined,
      action: undefined,
      cursor: undefined,
      limit,
    })
  ).items;
}

describe.skipIf(url === undefined)("curation publish chain", () => {
  it("approves entities then a relation and records publishing", async () => {
    const database = handle();
    const f = await seed(database);
    const service = buildService(database);

    const [aliceId, acmeId, relationId] = f.candidateIds as [string, string, string];
    await service.approve(f.orgId, await service.getCandidate(f.orgId, aliceId), f.userId, "seed");
    await service.approve(f.orgId, await service.getCandidate(f.orgId, acmeId), f.userId, "seed");
    const relation = await service.approve(
      f.orgId,
      await service.getCandidate(f.orgId, relationId),
      f.userId,
      "seed",
    );
    expect(relation.decision).toBe("approved");
    expect(relation.targetType).toBe("relation");

    const entities = await sql<{ status: string }>`
      select status from entities where namespace_id = ${f.namespaceId}
    `.execute(database);
    expect(entities.rows.map((row) => row.status)).toEqual(["published", "published"]);

    const records = await history(database, f.orgId, f.graphPublicId);
    expect(records).toHaveLength(3);
    expect(records.every((record) => record.action === "publish")).toBe(true);
    // Publish records carry the full after-snapshot and stage-2 defaults.
    const stored = await sql<{
      snapshot_after: { target_type: string; public_id: string; aliases: unknown[] } | null;
      snapshot_before: unknown;
      auto: boolean;
      actor_type: string;
      policy_hash: string | null;
      effective_ontology_version_id: string | null;
    }>`
      select snapshot_after, snapshot_before, auto, actor_type, policy_hash, effective_ontology_version_id
      from publish_records where namespace_id = ${f.namespaceId} order by id
    `.execute(database);
    expect(stored.rows).toHaveLength(3);
    for (const row of stored.rows) {
      expect(row.snapshot_before).toBeNull();
      expect(row.snapshot_after).toMatchObject({ target_type: expect.any(String), public_id: expect.any(String) });
      expect(row.auto).toBe(false);
      expect(row.actor_type).toBe("user");
      expect(row.policy_hash).toBeNull();
      // The fixture graph is unbound: legacy null EOV is tolerated.
      expect(row.effective_ontology_version_id).toBeNull();
    }
    const entityRecord = stored.rows.find((row) => row.snapshot_after?.target_type === "entity");
    expect(entityRecord?.snapshot_after?.aliases).toEqual([]);
  });

  it("flags a duplicate relation as conflicted without inserting it", async () => {
    const database = handle();
    const f = await seed(database);
    const service = buildService(database);
    for (const candidatePublicId of f.candidateIds) {
      await service.approve(
        f.orgId,
        await service.getCandidate(f.orgId, candidatePublicId),
        f.userId,
        "seed",
      );
    }

    // Second relation candidate pointing at the same endpoints.
    const duplicate = await sql<{ public_id: string }>`
      insert into candidates (public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash)
      values (
        ${id()}, ${f.orgId}, ${f.namespaceId}, ${f.runId}, 'relation',
        ${JSON.stringify({
          type_id: f.relationTypeId,
          subject_name: "Alice",
          object_name: "Acme",
          subject_tag_id: f.personClassId,
          object_tag_id: null,
          properties: {},
        })}::jsonb, 'h4'
      ) returning public_id
    `.execute(database);

    const result = await service.approve(
      f.orgId,
      await service.getCandidate(f.orgId, duplicate.rows[0]!.public_id),
      f.userId,
      "",
    );
    expect(result.decision).toBe("conflicted");
    const relations = await sql`select id from relations where namespace_id = ${f.namespaceId}`.execute(database);
    expect(relations.rows).toHaveLength(1);
  });

  it("deprecates a published relation and keeps the audit record", async () => {
    const database = handle();
    const f = await seed(database);
    const service = buildService(database);
    for (const candidatePublicId of f.candidateIds) {
      await service.approve(
        f.orgId,
        await service.getCandidate(f.orgId, candidatePublicId),
        f.userId,
        "seed",
      );
    }
    const relation = await sql<{ id: string; public_id: string; status: string }>`
      select id, public_id, status from relations where namespace_id = ${f.namespaceId}
    `.execute(database);
    expect(relation.rows[0]?.status).toBe("published");

    await service.deprecate(
      f.orgId,
      f.graphPublicId,
      {
        targetType: "relation",
        targetPublicId: relation.rows[0]!.public_id,
        reason: "superseded",
      },
      f.userId,
    );
    const after = await sql<{ status: string }>`
      select status from relations where id = ${relation.rows[0]!.id}
    `.execute(database);
    expect(after.rows[0]?.status).toBe("deprecated");
    const records = await history(database, f.orgId, f.graphPublicId);
    expect(records.some((record) => record.action === "deprecate")).toBe(true);
    const deprecateRecord = records.find((record) => record.action === "deprecate");
    expect(deprecateRecord?.snapshotBefore).toMatchObject({ status: "published" });
    expect(deprecateRecord?.snapshotAfter).toMatchObject({ status: "deprecated" });
  });

  it("publishes fact and event candidates with evidence, flags conflicts and deprecates", async () => {
    const database = handle();
    const f = await seed(database);
    const service = buildService(database);
    const [aliceId] = f.candidateIds as [string, string, string];
    await service.approve(f.orgId, await service.getCandidate(f.orgId, aliceId), f.userId, "seed");

    const evidence = await sql<{ id: string }>`
      insert into evidences (public_id, org_id, namespace_id, evidence_type, content, content_hash)
      values (${id()}, ${f.orgId}, ${f.namespaceId}, 'document_passage', 'Alice is 42', ${"c".repeat(64)})
      returning id
    `.execute(database);
    const evidenceId = Number(evidence.rows[0]!.id);
    const insertCandidate = async (targetType: string, payload: unknown, hash: string) => {
      const row = await sql<{ public_id: string }>`
        insert into candidates (
          public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash, evidence_ids
        ) values (
          ${id()}, ${f.orgId}, ${f.namespaceId}, ${f.runId}, ${targetType},
          ${JSON.stringify(payload)}::jsonb, ${hash}, ${[evidenceId]}::bigint[]
        ) returning public_id
      `.execute(database);
      return row.rows[0]!.public_id;
    };

    const factCandidate = await insertCandidate(
      "fact",
      {
        subject_name: "Alice",
        subject_tag_id: f.personClassId,
        predicate: "age",
        value: { type: "number", value: 42 },
        valid_from: "2026-01-01T00:00:00Z",
      },
      "h5",
    );
    const factResult = await service.approve(
      f.orgId,
      await service.getCandidate(f.orgId, factCandidate),
      f.userId,
      "seed",
    );
    expect(factResult).toMatchObject({ decision: "approved", targetType: "fact" });

    const eventCandidate = await insertCandidate(
      "event",
      {
        subject_name: "Alice",
        subject_tag_id: f.personClassId,
        event_type: "joined",
        occurred_at: "2026-02-01T00:00:00Z",
        properties: { team: "core" },
      },
      "h6",
    );
    const eventResult = await service.approve(
      f.orgId,
      await service.getCandidate(f.orgId, eventCandidate),
      f.userId,
      "seed",
    );
    expect(eventResult).toMatchObject({ decision: "approved", targetType: "event" });

    const facts = await sql<{ id: string; public_id: string; status: string; object_value: string }>`
      select id, public_id, status, object_value from facts where namespace_id = ${f.namespaceId}
    `.execute(database);
    expect(facts.rows).toHaveLength(1);
    expect(facts.rows[0]).toMatchObject({ status: "published", object_value: "42" });
    const factValues = await sql<{ number_value: string }>`
      select number_value from fact_values where fact_id = ${facts.rows[0]!.id}
    `.execute(database);
    expect(Number(factValues.rows[0]?.number_value)).toBe(42);
    const events = await sql<{ id: string; status: string; properties: unknown }>`
      select id, status, properties from events where namespace_id = ${f.namespaceId}
    `.execute(database);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({ status: "published", properties: { team: "core" } });
    // Curation publish emits .published exactly once; no creation events here.
    const factOutbox = await sql<{ event_type: string }>`
      select event_type from outbox_events
      where aggregate_type = 'fact' and aggregate_id = ${facts.rows[0]!.id} order by id
    `.execute(database);
    expect(factOutbox.rows.map((r) => r.event_type)).toEqual(["fact.published"]);
    const eventOutbox = await sql<{ event_type: string }>`
      select event_type from outbox_events
      where aggregate_type = 'event' and aggregate_id = ${events.rows[0]!.id} order by id
    `.execute(database);
    expect(eventOutbox.rows.map((r) => r.event_type)).toEqual(["event.published"]);
    const links = await sql<{ target_type: string; count: number }>`
      select target_type, count(*)::int as count from evidence_links
      where evidence_id = ${evidenceId} and target_id is not null
      group by target_type order by target_type
    `.execute(database);
    expect(links.rows).toEqual([
      { target_type: "event", count: 1 },
      { target_type: "fact", count: 1 },
    ]);

    const duplicate = await insertCandidate(
      "fact",
      {
        subject_name: "Alice",
        subject_tag_id: f.personClassId,
        predicate: "age",
        value: { type: "number", value: 43 },
        valid_from: "2026-06-01T00:00:00Z",
      },
      "h7",
    );
    const conflict = await service.approve(
      f.orgId,
      await service.getCandidate(f.orgId, duplicate),
      f.userId,
      "",
    );
    expect(conflict.decision).toBe("conflicted");
    const stillOne = await sql<{ count: number }>`
      select count(*)::int as count from facts where namespace_id = ${f.namespaceId} and status = 'published'
    `.execute(database);
    expect(stillOne.rows[0]!.count).toBe(1);

    await service.deprecate(
      f.orgId,
      f.graphPublicId,
      {
        targetType: "fact",
        targetPublicId: facts.rows[0]!.public_id,
        reason: "superseded",
      },
      f.userId,
    );
    const deprecated = await sql<{ status: string }>`
      select status from facts where id = ${facts.rows[0]!.id}
    `.execute(database);
    expect(deprecated.rows[0]?.status).toBe("deprecated");
    const records = await history(database, f.orgId, f.graphPublicId);
    expect(records.find((record) => record.action === "deprecate")).toMatchObject({
      targetType: "fact",
      targetPublicId: facts.rows[0]!.public_id,
    });
  });

  it("curation deprecate waiting on a row lock records a timestamp after the wait", async () => {
    const database = handle();
    const f = await seed(database);
    const service = buildService(database);
    const [aliceId] = f.candidateIds as [string, string, string];
    await service.approve(f.orgId, await service.getCandidate(f.orgId, aliceId), f.userId, "seed");
    const alice = await sql<{ id: string }>`
      select id from entities where namespace_id = ${f.namespaceId} limit 1
    `.execute(database);
    const fact = await sql<{ id: string; public_id: string }>`
      insert into facts (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, valid_from, created_by, status)
      values (${id()}, ${f.orgId}, ${f.namespaceId}, ${alice.rows[0]!.id}, 'age', 'number', '42', ${new Date("2026-01-01T00:00:00Z")}, ${f.userId}, 'published')
      returning id, public_id
    `.execute(database);
    const factId = Number(fact.rows[0]!.id);
    await sql`
      insert into fact_values (fact_id, value_type, number_value) values (${factId}, 'number', 42)
    `.execute(database);

    const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const holder = withTransaction(database, async (trx) => {
      await sql`select id from facts where id = ${factId} for update`.execute(trx);
      locked();
      await held;
    });
    await isLocked;
    const deprecating = service.deprecate(
      f.orgId,
      f.graphPublicId,
      { targetType: "fact", targetPublicId: fact.rows[0]!.public_id, reason: "superseded" },
      f.userId,
    );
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
      select recorded_at from fact_revisions where fact_id = ${factId} and change_kind = 'deprecate'
    `.execute(database);
    expect(revision.rows[0]!.recorded_at.getTime()).toBeGreaterThanOrEqual(beforeRelease.getTime());
  });

  it("isolates reviews and publish history by namespace", async () => {
    const database = handle();
    const f = await seed(database);
    const otherNamespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${id()}, ${f.orgId}, ${`other ${id()}`})
      returning id
    `.execute(database);
    const otherNamespaceId = Number(otherNamespace.rows[0]!.id);
    const otherGraphPublicId = id();
    const otherOntology = await sql<{ id: string }>`
      insert into ontologies (public_id, layer, org_id, name)
      values (${id()}, 'customer', ${f.orgId}, ${`graph:${id()}`}) returning id
    `.execute(database);
    await sql`
      insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, status)
      values (
        ${otherGraphPublicId}, ${f.orgId}, ${otherNamespaceId},
        ${otherOntology.rows[0]!.id}, ${`graph ${id()}`}, 'active'
      )
    `.execute(database);
    const otherDocument = await sql<{ id: string }>`
      insert into documents (public_id, org_id, namespace_id, title)
      values (${id()}, ${f.orgId}, ${otherNamespaceId}, 'Other Doc')
      returning id
    `.execute(database);
    const otherVersion = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no,
        content_hash, storage_uri, parse_status
      ) values (
        ${id()}, ${f.orgId}, ${otherNamespaceId},
        ${otherDocument.rows[0]!.id}, 1, ${"d".repeat(64)}, 's3://y', 'parsed'
      ) returning id
    `.execute(database);
    const otherRun = await sql<{ id: string }>`
      insert into extraction_runs (
        public_id, org_id, namespace_id, graph_id, document_id, document_version_id,
        pipeline_version, prompt_version, status
      )
      select ${id()}, ${f.orgId}, ${otherNamespaceId},
             g.id, ${otherDocument.rows[0]!.id}, ${otherVersion.rows[0]!.id},
             'v1', 'v1', 'succeeded'
      from knowledge_graphs g
      where g.public_id = ${otherGraphPublicId}
      returning id
    `.execute(database);
    await sql`
      insert into candidates (public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash)
      values (
        ${id()}, ${f.orgId}, ${otherNamespaceId}, ${otherRun.rows[0]!.id},
        'entity', ${JSON.stringify({ class_id: f.personClassId, name: "Other", properties: {} })}::jsonb, 'other'
      )
    `.execute(database);
    await sql`
      insert into publish_records (
        public_id, org_id, namespace_id, target_type, target_id, target_public_id,
        version, action, published_by, evidence_ids, reason
      ) values (
        ${id()}, ${f.orgId}, ${otherNamespaceId}, 'entity', 1, 'other',
        1, 'publish', ${f.userId}, '{}'::bigint[], 'other'
      )
    `.execute(database);

    const service = buildService(database);
    const ownReviews = await service.listReviews(f.orgId, f.graphPublicId, {
      status: undefined,
      targetType: undefined,
      hasValidationErrors: undefined,
      minConfidence: undefined,
      maxConfidence: undefined,
      cursor: undefined,
      limit: 20,
    });
    expect(ownReviews.items.every((item) => item.namespaceId === f.namespaceId)).toBe(true);
    expect(ownReviews.items).toHaveLength(3);

    const otherReviews = await service.listReviews(f.orgId, otherGraphPublicId, {
      status: undefined,
      targetType: undefined,
      hasValidationErrors: undefined,
      minConfidence: undefined,
      maxConfidence: undefined,
      cursor: undefined,
      limit: 20,
    });
    expect(otherReviews.items).toHaveLength(1);
    expect(otherReviews.items[0]?.payload).toMatchObject({ name: "Other" });

    const ownHistory = await history(database, f.orgId, f.graphPublicId);
    expect(ownHistory).toEqual([]);
    const otherHistory = await history(database, f.orgId, otherGraphPublicId);
    expect(otherHistory).toHaveLength(1);
    expect(otherHistory[0]?.reason).toBe("other");
  });

  it("records publication mappings with link kinds and publish records", async () => {
    const database = handle();
    const f = await seed(database);
    const service = buildService(database);
    const [aliceId, acmeId, relationId] = f.candidateIds as [string, string, string];
    await service.approve(f.orgId, await service.getCandidate(f.orgId, aliceId), f.userId, "seed");
    await service.approve(f.orgId, await service.getCandidate(f.orgId, acmeId), f.userId, "seed");
    await service.approve(f.orgId, await service.getCandidate(f.orgId, relationId), f.userId, "seed");

    const mappings = await sql<{
      candidate_public_id: string; target_type: string; link_kind: string; publish_record_id: string | null;
    }>`
      select c.public_id as candidate_public_id, cp.target_type, cp.link_kind, cp.publish_record_id
      from candidate_publications cp
      join candidates c on c.id = cp.candidate_id
      where c.namespace_id = ${f.namespaceId}
      order by c.id, cp.id
    `.execute(database);
    // Entity approvals map one created object each; the relation approval also
    // maps its two already-published endpoints as updated auxiliaries.
    expect(mappings.rows.map((row) => [row.candidate_public_id, row.target_type, row.link_kind])).toEqual([
      [aliceId, "entity", "created"],
      [acmeId, "entity", "created"],
      [relationId, "relation", "created"],
      [relationId, "entity", "updated"],
      [relationId, "entity", "updated"],
    ]);
    expect(mappings.rows.every((row) => row.publish_record_id !== null)).toBe(true);

    const statuses = await sql<{ status: string }>`
      select status from candidates where namespace_id = ${f.namespaceId} order by id
    `.execute(database);
    expect(statuses.rows.map((row) => row.status)).toEqual(["published", "published", "published"]);

    // Re-approval is idempotent: no new mappings or records.
    const again = await service.approve(f.orgId, await service.getCandidate(f.orgId, aliceId), f.userId, "seed");
    expect(again.decision).toBe("already");
    const after = await sql<{ count: number }>`
      select count(*)::int as count from candidate_publications cp
      join candidates c on c.id = cp.candidate_id where c.namespace_id = ${f.namespaceId}
    `.execute(database);
    expect(after.rows[0]!.count).toBe(5);
    const records = await history(database, f.orgId, f.graphPublicId);
    expect(records).toHaveLength(3);
  });

  it("approve persists writer validation errors without touching status", async () => {
    const database = handle();
    const f = await seed(database);
    const errors = [
      { code: "ontology_rule_violation", field: "age", object_type: "entity" },
      {
        code: "ontology_rule_violation",
        field: "name",
        message: "name must match the pattern",
        rule_id: 12,
        rule_kind: "property_regex",
        object_type: "entity",
      },
    ];
    const service = new CurationService(
      createReviewCandidateStore(database),
      createGraphDirectory(database),
      {
        publish: async () => ({ status: "invalid" as const, errors }),
        deprecate: async () => undefined,
      },
      new PostgresCurationRepository(database),
    );
    const [aliceId] = f.candidateIds as [string, string, string];
    await expect(
      service.approve(f.orgId, await service.getCandidate(f.orgId, aliceId), f.userId, "seed"),
    ).rejects.toMatchObject({ code: "candidate_validation_failed", status: 422 });

    const row = await sql<{ status: string; validation_errors: unknown }>`
      select status, validation_errors from candidates where public_id = ${aliceId}
    `.execute(database);
    expect(row.rows[0]!.status).toBe("proposed");
    expect(row.rows[0]!.validation_errors).toEqual(errors);
    // Contract lock (Task 2.6): persisted errors stay contracts snake_case.
    for (const error of errors) {
      expect(candidateValidationErrorSchema.safeParse(error).success).toBe(true);
    }
    const records = await history(database, f.orgId, f.graphPublicId);
    expect(records).toEqual([]);
    const mappings = await sql`
      select cp.id from candidate_publications cp
      join candidates c on c.id = cp.candidate_id where c.public_id = ${aliceId}
    `.execute(database);
    expect(mappings.rows).toEqual([]);
  });

  it("approve rejects structurally flagged candidates with 422 and publishes nothing (bound EOV)", async () => {
    const database = handle();
    const f = await seed(database);
    // Bind the fixture graph so the real writer enforces the bound EOV. The
    // writer's endpoint refs read ontology_classes.class_key directly, so give
    // the legacy classes logical keys before binding.
    await sql`
      update ontology_classes set class_key = lower(name)
      where ontology_id = (select ontology_id from knowledge_graphs where id = ${f.graphId})
    `.execute(database);
    await withTransaction(database, async (trx) => {
      const repo = new PostgresEovBindingRepository(trx, new PostgresOutboxWriter());
      const context = await repo.loadGraph(f.graphId);
      await repo.rebind(context!, "initial", f.userId);
    });
    // Pre-create both endpoints as Person so no auxiliary writes can occur.
    for (const name of ["Alice", "Bob"]) {
      await sql`
        insert into entities (
          public_id, org_id, namespace_id, class_id, canonical_name, normalized_name,
          properties, visibility, created_by, status
        ) values (
          ${id()}, ${f.orgId}, ${f.namespaceId}, ${f.personClassId}, ${name},
          ${normalizeEntityName(name)}, '{}'::jsonb, 'space', ${f.userId}, 'published'
        )
      `.execute(database);
    }
    // EMPLOYED_BY declares Person -> Organization; a Person object is flagged.
    const flagged = await sql<{ public_id: string }>`
      insert into candidates (public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash)
      values (${id()}, ${f.orgId}, ${f.namespaceId}, ${f.runId}, 'relation',
        ${JSON.stringify({
          type_id: f.relationTypeId, subject_name: "Alice", object_name: "Bob",
          subject_tag_id: f.personClassId, object_tag_id: f.personClassId, properties: {},
        })}::jsonb, 'h-flagged')
      returning public_id
    `.execute(database);
    const flaggedId = flagged.rows[0]!.public_id;
    const service = buildService(database);
    await expect(
      service.approve(f.orgId, await service.getCandidate(f.orgId, flaggedId), f.userId, "review"),
    ).rejects.toMatchObject({ code: "candidate_validation_failed", status: 422 });

    const row = await sql<{ status: string; validation_errors: unknown }>`
      select status, validation_errors from candidates where public_id = ${flaggedId}
    `.execute(database);
    expect(row.rows[0]!.status).toBe("proposed");
    expect(row.rows[0]!.validation_errors).toEqual([
      expect.objectContaining({ code: "class_mismatch", field: "object" }),
    ]);
    // Real writer errors reach the DB in contracts wire shape (Task 2.6).
    for (const error of row.rows[0]!.validation_errors as unknown[]) {
      expect(candidateValidationErrorSchema.safeParse(error).success).toBe(true);
      expect(error).not.toHaveProperty("objectType");
    }
    expect((await sql`select id from relations where namespace_id = ${f.namespaceId}`.execute(database)).rows).toEqual([]);
    expect(await history(database, f.orgId, f.graphPublicId)).toEqual([]);
    const mappings = await sql`
      select cp.id from candidate_publications cp
      join candidates c on c.id = cp.candidate_id where c.public_id = ${flaggedId}
    `.execute(database);
    expect(mappings.rows).toEqual([]);

    // A flagged candidate whose endpoints do NOT pre-exist must not leave
    // auxiliary entity rows or outbox events behind either.
    const outboxBefore = (await sql<{ n: string }>`
      select count(*)::text as n from outbox_events where namespace_id = ${f.namespaceId}
    `.execute(database)).rows[0]!.n;
    const flagged2 = await sql<{ public_id: string }>`
      insert into candidates (public_id, org_id, namespace_id, run_id, target_type, payload, payload_hash)
      values (${id()}, ${f.orgId}, ${f.namespaceId}, ${f.runId}, 'relation',
        ${JSON.stringify({
          type_id: f.relationTypeId, subject_name: "Carol", object_name: "Dave",
          subject_tag_id: f.personClassId, object_tag_id: f.personClassId, properties: {},
        })}::jsonb, 'h-flagged-2')
      returning public_id
    `.execute(database);
    const flagged2Id = flagged2.rows[0]!.public_id;
    await expect(
      service.approve(f.orgId, await service.getCandidate(f.orgId, flagged2Id), f.userId, "review"),
    ).rejects.toMatchObject({ code: "candidate_validation_failed", status: 422 });
    // Only the two pre-created endpoints exist; no auxiliary writes committed.
    expect((await sql`select id from entities where namespace_id = ${f.namespaceId}`.execute(database)).rows).toHaveLength(2);
    expect((await sql`select id from relations where namespace_id = ${f.namespaceId}`.execute(database)).rows).toEqual([]);
    expect((await sql<{ n: string }>`
      select count(*)::text as n from outbox_events where namespace_id = ${f.namespaceId}
    `.execute(database)).rows[0]!.n).toBe(outboxBefore);
    expect(await history(database, f.orgId, f.graphPublicId)).toEqual([]);
  });
});
