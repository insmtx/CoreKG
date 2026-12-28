import { expect, it } from "vitest";
import { sql } from "kysely";
import { createServer, PostgresOutboxWriter, withTransaction, type Db } from "@corekg/framework";
import { graphObjectSnapshotSchema, type GraphObjectSnapshot } from "@corekg/contracts";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { Id } from "@corekg/shared";
import { EntityService } from "../src/application/entity-service.js";
import { EventService } from "../src/application/event-service.js";
import { FactService } from "../src/application/fact-service.js";
import { GraphConflictService } from "../src/application/graph-conflict-service.js";
import { GraphService } from "../src/application/graph-service.js";
import { ObjectHistoryService } from "../src/application/object-history-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { RelationService } from "../src/application/relation-service.js";
import type { GraphTransactions } from "../src/application/graph-ports.js";
import { entityDeletedEvent } from "../src/application/knowledge-events.js";
import { createGraphDirectory } from "../src/infrastructure/graph-directory.js";
import { createGraphPublicationWriter } from "../src/infrastructure/graph-publication.writer.js";
import { createPublishRecordRestorer } from "../src/infrastructure/publish-record-restorer.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresKnowledgeTransactions } from "../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresObjectHistoryRepository } from "../src/infrastructure/postgres-object-history.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../src/infrastructure/postgres-relation.repository.js";
import { PostgresEovBindingRepository } from "../src/infrastructure/postgres-eov-binding.repository.js";
import { registerEntityRoutes } from "../src/interfaces/entity.routes.js";
import { registerHistoryRoutes } from "../src/interfaces/history.routes.js";
import type { Authorizer } from "../src/interfaces/http.js";
import { grantAcl, spaceReader } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph, type BoundGraphFixture } from "./support/fixtures.js";
import { seedEvidenceLink, seedRelation } from "./support/operation-seeds.js";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";

const allowed: Authorizer = { require: async () => undefined };

function server() {
  return createServer({
    service: "publish-record-history-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
}

function pgServices(db: Db, authority: GraphReadContextAuthority) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entityRepository = new PostgresEntityRepository(db);
  const relationRepository = new PostgresRelationRepository(db);
  const factRepository = new PostgresFactRepository(db);
  const eventRepository = new PostgresEventRepository(db);
  const queryRepository = new PostgresGraphQueryRepository(db);
  const graphRepository = new PostgresGraphRepository(db);
  const transactions = new PostgresKnowledgeTransactions(db, new PostgresOutboxWriter());
  const historyRepository = new PostgresObjectHistoryRepository(db);
  return {
    ontology,
    entityRepository,
    relationRepository,
    factRepository,
    eventRepository,
    queryRepository,
    graphRepository,
    transactions,
    entities: new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db)),
    relations: new RelationService(relationRepository, entityRepository, ontology, authority, new PostgresRelationTransactions(db)),
    facts: new FactService(factRepository, entityRepository, ontology, authority, transactions, queryRepository),
    events: new EventService(eventRepository, entityRepository, ontology, authority, transactions, queryRepository),
    conflicts: new GraphConflictService(graphRepository, factRepository, queryRepository, transactions, authority),
    history: new ObjectHistoryService(
      historyRepository,
      { entities: entityRepository, relations: relationRepository, facts: factRepository, events: eventRepository },
      authority,
    ),
    writer: createGraphPublicationWriter(db),
    restorer: createPublishRecordRestorer(db),
  };
}

async function personClassId(db: Db): Promise<number> {
  const row = await sql<{ id: string }>`
    select id from ontology_classes where name = 'Person' limit 1
  `.execute(db);
  return Number(row.rows[0]!.id);
}

async function eovPublicId(db: Db, eovId: Id): Promise<string> {
  const row = await sql<{ public_id: string }>`
    select public_id from ontology_effective_versions where id = ${eovId}
  `.execute(db);
  return row.rows[0]!.public_id;
}

interface RecordRow {
  id: string;
  public_id: string;
  action: string;
  version: number;
  target_id: string;
  target_public_id: string;
  snapshot_before: GraphObjectSnapshot | null;
  snapshot_after: GraphObjectSnapshot | null;
  effective_ontology_version_id: string | null;
  actor_type: string;
  auto: boolean;
  policy_hash: string | null;
  restored_from: string | null;
  published_by: string | null;
  reason: string;
}

async function recordsFor(db: Db, targetType: string, targetId: Id): Promise<RecordRow[]> {
  const result = await sql<RecordRow>`
    select id, public_id, action, version, target_id, target_public_id,
           snapshot_before, snapshot_after, effective_ontology_version_id,
           actor_type, auto, policy_hash, restored_from, published_by, reason
    from publish_records
    where target_type = ${targetType} and target_id = ${targetId}
    order by id
  `.execute(db);
  return result.rows;
}

/** Inserts a publish record the way curation approve does after writer.publish. */
async function insertPublishRecord(
  db: Db,
  f: BoundGraphFixture,
  input: {
    targetType: "entity" | "relation" | "fact" | "event";
    targetId: Id;
    targetPublicId: string;
    version: number;
    action: string;
    snapshotBefore?: GraphObjectSnapshot | null | undefined;
    snapshotAfter?: GraphObjectSnapshot | null | undefined;
    eovId?: Id | null | undefined;
    evidenceIds?: Id[] | undefined;
  },
): Promise<{ id: number; publicId: string }> {
  const publicId = `pr${Math.random().toString(36).slice(2, 12)}`;
  const row = await sql<{ id: string }>`
    insert into publish_records (
      public_id, org_id, namespace_id, target_type, target_id, target_public_id,
      version, action, published_by, evidence_ids, reason,
      snapshot_before, snapshot_after, effective_ontology_version_id
    ) values (
      ${publicId}, ${f.orgId}, ${f.namespaceId}, ${input.targetType}, ${input.targetId},
      ${input.targetPublicId}, ${input.version}, ${input.action}, ${f.userId},
      ${input.evidenceIds ?? []}::bigint[], '',
      ${input.snapshotBefore === undefined || input.snapshotBefore === null ? null : JSON.stringify(input.snapshotBefore)}::jsonb,
      ${input.snapshotAfter === undefined || input.snapshotAfter === null ? null : JSON.stringify(input.snapshotAfter)}::jsonb,
      ${input.eovId ?? null}
    ) returning id
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId };
}

describeDb("publish snapshots, delete, history, restore (real PG)", () => {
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

  it("writer.publish captures the full after-snapshot, bound EOV and stage-2 defaults", async () => {
    const { db, f, services } = await setup();
    const classId = await personClassId(db);
    const outcome = await services.writer.publish({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      createdBy: f.userId,
      targetType: "entity",
      payload: { class_id: classId, name: "Bob", properties: { name: "Bob" } },
      confidence: null,
    });
    expect(outcome.status).toBe("published");
    if (outcome.status !== "published") return;
    expect(outcome.snapshotBefore).toBeNull();
    expect(outcome.effectiveOntologyVersionId).toBe(f.eovId);
    const eovPid = await eovPublicId(db, f.eovId);
    expect(outcome.snapshotAfter).toMatchObject({
      schema_version: 1,
      target_type: "entity",
      public_id: outcome.publicId,
      class_id: classId,
      class_key: "person",
      name: "Bob",
      properties: { name: "Bob" },
      visibility: "space",
      status: "published",
      version: 1,
      merged_into: null,
      effective_ontology_version_id: eovPid,
      aliases: [],
    });

    // Dedupe hit: before-snapshot captures the pre-publish state.
    const again = await services.writer.publish({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      createdBy: f.userId,
      targetType: "entity",
      payload: { class_id: classId, name: "Bob", properties: { name: "Bob" } },
      confidence: null,
    });
    expect(again.status).toBe("published");
    if (again.status !== "published") return;
    expect(again.linkKind).toBe("updated");
    expect(again.snapshotBefore).toEqual(outcome.snapshotAfter);
    expect(again.snapshotAfter).toEqual(outcome.snapshotAfter);
  });

  it("writer.deprecate returns before/after snapshots and accepts the legacy numeric id", async () => {
    const { f, services, alice } = await setup();
    const deprecated = await services.writer.deprecate({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      targetType: "entity",
      targetPublicId: alice.publicId,
      actorId: f.userId,
      reason: "cleanup",
    });
    expect(deprecated).toMatchObject({ targetId: alice.id, targetPublicId: alice.publicId, version: 2 });
    expect(deprecated?.snapshotBefore).toMatchObject({ status: "published", version: 1 });
    expect(deprecated?.snapshotAfter).toMatchObject({ status: "deprecated", version: 2 });
    expect(deprecated?.effectiveOntologyVersionId).toBe(f.eovId);

    // Idempotent re-deprecate: before == after == current state.
    const noop = await services.writer.deprecate({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      targetType: "entity",
      targetId: alice.id,
      actorId: f.userId,
      reason: "",
    });
    expect(noop?.version).toBe(2);
    expect(noop?.snapshotBefore).toEqual(noop?.snapshotAfter);
    expect(noop?.snapshotAfter).toMatchObject({ status: "deprecated" });

    await expect(
      services.writer.deprecate({
        orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity",
        targetPublicId: alice.publicId, targetId: alice.id, actorId: f.userId, reason: "",
      } as never),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(
      services.writer.deprecate({
        orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity",
        actorId: f.userId, reason: "",
      } as never),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(
      services.writer.deprecate({
        orgId: f.orgId, namespaceId: f.namespaceId, targetType: "entity",
        targetId: 99999999, actorId: f.userId, reason: "",
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(
      await services.writer.deprecate({
        orgId: f.orgId, namespaceId: f.namespaceId + 999, targetType: "entity",
        targetPublicId: alice.publicId, actorId: f.userId, reason: "",
      }),
    ).toBeUndefined();
  });

  it("entity PATCH and alias add/remove write update records with snapshots", async () => {
    const { db, f, services, alice } = await setup();
    await services.entities.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      name: "Alicia", properties: { name: "Alicia" }, updatedBy: f.userId,
    });
    const alias = await services.entities.addAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      alias: "Al", updatedBy: f.userId,
    });
    await services.entities.removeAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      aliasPublicId: alias.publicId, updatedBy: f.userId,
    });
    const records = await recordsFor(db, "entity", alice.id);
    expect(records.map((r) => r.action)).toEqual(["update", "update", "update"]);
    for (const record of records) {
      expect(record.actor_type).toBe("user");
      expect(record.auto).toBe(false);
      expect(record.policy_hash).toBeNull();
      expect(Number(record.effective_ontology_version_id)).toBe(f.eovId);
      expect(Number(record.published_by)).toBe(f.userId);
      expect(record.snapshot_before).not.toBeNull();
      expect(record.snapshot_after).not.toBeNull();
    }
    expect(records[0]!.snapshot_before).toMatchObject({ name: "Alice" });
    expect(records[0]!.snapshot_after).toMatchObject({ name: "Alicia" });
    expect(records[1]!.snapshot_after).toMatchObject({ aliases: [{ alias: "Al", source: "manual" }] });
    expect(records[2]!.snapshot_after).toMatchObject({ aliases: [] });
    // Idempotent alias re-add writes nothing: re-adding an alias already held
    // is a no-op. The first call re-creates "Al" (record 4); the second does not.
    await services.entities.addAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      alias: "Al", updatedBy: f.userId,
    });
    await services.entities.addAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      alias: "Al", updatedBy: f.userId,
    });
    expect((await recordsFor(db, "entity", alice.id)).length).toBe(4);
  });

  it("relation PATCH writes an update record with relation_key and EOV", async () => {
    const { db, f, services, alice } = await setup();
    const acme = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Organization", name: "Acme",
      properties: { name: "Acme" }, createdBy: f.userId, status: "published",
    });
    const relation = await services.relations.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      relationType: "EMPLOYED_BY", objectId: acme.id, createdBy: f.userId, status: "published",
    });
    await services.relations.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: relation.publicId,
      properties: { since: "2026" }, updatedBy: f.userId,
    });
    const records = await recordsFor(db, "relation", relation.id);
    expect(records.map((r) => r.action)).toEqual(["update"]);
    expect(records[0]!.snapshot_before).toMatchObject({
      target_type: "relation",
      relation_key: "employed_by",
      subject_public_id: alice.publicId,
      object_public_id: acme.publicId,
      properties: {},
    });
    expect(records[0]!.snapshot_after).toMatchObject({ properties: { since: "2026" } });
    expect(Number(records[0]!.effective_ontology_version_id)).toBe(f.eovId);
  });

  it("fact/event PATCH and deprecate write records with before/after snapshots", async () => {
    const { db, f, services, alice } = await setup();
    const fact = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "v1" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    await sql`update facts set status = 'published' where id = ${fact.id}`.execute(db);
    await services.facts.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      version: 1, value: { type: "string", value: "v2" }, reason: "fix", updatedBy: f.userId,
    });
    await services.facts.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      reason: "retracted", updatedBy: f.userId,
    });
    const factRecords = await recordsFor(db, "fact", fact.id);
    expect(factRecords.map((r) => r.action)).toEqual(["update", "deprecate"]);
    expect(factRecords[0]!.snapshot_before).toMatchObject({
      target_type: "fact", value: { type: "string", value: "v1" }, status: "published",
    });
    expect(factRecords[0]!.snapshot_after).toMatchObject({ value: { type: "string", value: "v2" } });
    expect(factRecords[1]!.snapshot_before).toMatchObject({ status: "published", version: 2 });
    expect(factRecords[1]!.snapshot_after).toMatchObject({ status: "deprecated", version: 3 });
    expect(Number(factRecords[0]!.effective_ontology_version_id)).toBe(f.eovId);

    const event = await services.events.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      eventType: "signed", occurredAt: new Date(T0), properties: { deal: "x" }, createdBy: f.userId,
    });
    await sql`update events set status = 'published' where id = ${event.id}`.execute(db);
    await services.events.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: event.publicId,
      version: 1, properties: { deal: "y" }, reason: "fix", updatedBy: f.userId,
    });
    await services.events.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: event.publicId,
      reason: "retracted", updatedBy: f.userId,
    });
    const eventRecords = await recordsFor(db, "event", event.id);
    expect(eventRecords.map((r) => r.action)).toEqual(["update", "deprecate"]);
    expect(eventRecords[0]!.snapshot_before).toMatchObject({
      target_type: "event", properties: { deal: "x" },
    });
    expect(eventRecords[0]!.snapshot_after).toMatchObject({ properties: { deal: "y" } });
    expect(eventRecords[1]!.snapshot_after).toMatchObject({ status: "deprecated" });
  });

  it("conflict resolve records carry fact snapshots and EOV", async () => {
    const { db, f, services, alice } = await setup();
    const a = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "x" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    const b = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "y" },
      validFrom: new Date(T1), createdBy: f.userId,
    });
    await sql`update facts set status = 'published' where id = any(${[a.id, b.id]}::bigint[])`.execute(db);
    await services.conflicts.resolve({
      orgId: f.orgId, namespaceId: f.namespaceId, factA: a.publicId, factB: b.publicId,
      action: "keep_a", actorId: f.userId, reason: "trusted",
    });
    const records = await recordsFor(db, "fact", b.id);
    expect(records.map((r) => r.action)).toEqual(["deprecate"]);
    expect(records[0]!.snapshot_before).toMatchObject({ status: "published", value: { type: "string", value: "y" } });
    expect(records[0]!.snapshot_after).toMatchObject({ status: "deprecated" });
    expect(Number(records[0]!.effective_ontology_version_id)).toBe(f.eovId);
    expect(records[0]!.reason).toBe("trusted");
  });

  it("entity delete removes aliases, writes a delete record and emits entity.deleted", async () => {
    const { db, f, services } = await setup();
    const bob = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob",
      properties: { name: "Bob" }, createdBy: f.userId, status: "published",
      aliases: ["Bobby"],
    });
    await services.entities.delete({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: bob.publicId,
      actorId: f.userId, reason: "gdpr",
    });
    expect(await sql`select id from entities where id = ${bob.id}`.execute(db)).toMatchObject({ rows: [] });
    expect(await sql`select id from entity_aliases where entity_id = ${bob.id}`.execute(db)).toMatchObject({ rows: [] });
    const records = await recordsFor(db, "entity", bob.id);
    expect(records.map((r) => r.action)).toEqual(["delete"]);
    expect(records[0]!.version).toBe(1);
    expect(records[0]!.snapshot_before).toMatchObject({ name: "Bob", aliases: [{ alias: "Bobby" }] });
    expect(records[0]!.snapshot_after).toBeNull();
    expect(records[0]!.reason).toBe("gdpr");
    const outbox = await sql<{ event_type: string }>`
      select event_type from outbox_events
      where aggregate_type = 'entity' and aggregate_id = ${String(bob.id)} order by id
    `.execute(db);
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["entity.created", "entity.deleted"]);
    // The helper exists and matches the registered contract payload.
    expect(entityDeletedEvent({ id: bob.id, orgId: f.orgId, namespaceId: f.namespaceId, version: 1 }).payload)
      .toEqual({ entity_id: String(bob.id) });
  });

  it("entity delete is blocked with a reference summary while FK references exist", async () => {
    const { db, f, services, alice } = await setup();
    await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "v" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    await expect(
      services.entities.delete({
        orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, actorId: f.userId,
      }),
    ).rejects.toMatchObject({ code: "object_in_use", status: 409 });
    expect(await sql`select id from entities where id = ${alice.id}`.execute(db)).toMatchObject({
      rows: [{ id: String(alice.id) }],
    });
    expect(await recordsFor(db, "entity", alice.id)).toEqual([]);
  });

  it("relation delete hard-deletes with a delete record and relation.deleted", async () => {
    const { db, f, services, alice } = await setup();
    const acme = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Organization", name: "Acme",
      properties: { name: "Acme" }, createdBy: f.userId, status: "published",
    });
    const relation = await seedRelation(db, f, alice, acme);
    await services.relations.delete({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: relation.publicId, actorId: f.userId,
    });
    expect(await sql`select id from relations where id = ${relation.id}`.execute(db)).toMatchObject({ rows: [] });
    const records = await recordsFor(db, "relation", relation.id);
    expect(records.map((r) => r.action)).toEqual(["delete"]);
    expect(records[0]!.snapshot_before).toMatchObject({ target_type: "relation", public_id: relation.publicId });
    expect(records[0]!.snapshot_after).toBeNull();
    const outbox = await sql<{ event_type: string }>`
      select event_type from outbox_events
      where aggregate_type = 'relation' and aggregate_id = ${String(relation.id)}
    `.execute(db);
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["relation.deleted"]);
  });

  it("fact/event delete cascades revisions, values and evidence links without deleted events", async () => {
    const { db, f, services, alice } = await setup();
    const fact = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "v1" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    await sql`update facts set status = 'published' where id = ${fact.id}`.execute(db);
    await seedEvidenceLink(db, f, "fact", fact);
    await services.facts.delete({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId, actorId: f.userId,
    });
    for (const table of ["facts", "fact_values", "fact_revisions"]) {
      const column = table === "facts" ? "id" : "fact_id";
      const result = await sql`select ${sql.ref(column)} from ${sql.table(table)} where ${sql.ref(column)} = ${fact.id}`.execute(db);
      expect(result.rows).toEqual([]);
    }
    expect(
      await sql`select id from evidence_links where target_type = 'fact' and target_id = ${fact.id}`.execute(db),
    ).toMatchObject({ rows: [] });
    const factRecords = await recordsFor(db, "fact", fact.id);
    expect(factRecords.map((r) => r.action)).toEqual(["delete"]);
    expect(factRecords[0]!.snapshot_before).toMatchObject({ value: { type: "string", value: "v1" } });
    expect(factRecords[0]!.snapshot_after).toBeNull();

    const event = await services.events.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      eventType: "signed", occurredAt: new Date(T0), createdBy: f.userId,
    });
    await services.events.delete({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: event.publicId, actorId: f.userId,
    });
    expect(await sql`select id from events where id = ${event.id}`.execute(db)).toMatchObject({ rows: [] });
    expect(await sql`select id from event_revisions where event_id = ${event.id}`.execute(db)).toMatchObject({ rows: [] });
    expect((await recordsFor(db, "event", event.id)).map((r) => r.action)).toEqual(["delete"]);
    // No fact.deleted / event.deleted contract exists: nothing emitted for them.
    const outbox = await sql<{ event_type: string }>`
      select event_type from outbox_events
      where aggregate_type = 'fact' and aggregate_id = ${String(fact.id)}
    `.execute(db);
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["fact.proposed"]);
  });

  it("DELETE /v3/entities/:id routes through auth and returns 204 / 404", async () => {
    const { f, authority, services } = await setup();
    const bob = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob",
      properties: { name: "Bob" }, createdBy: f.userId, status: "published",
    });
    const app = server();
    registerEntityRoutes(app, {
      entities: services.entities,
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => ({ orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0, kind: "user" as const }),
      },
      authorizer: allowed,
      authority,
      namespaceDirectory: { resolve: async (_orgId, ids) => ids.map(() => f.namespaceId) },
    });
    const ok = await app.inject({ method: "DELETE", url: `/v3/entities/${bob.publicId}`, payload: { reason: "cleanup" } });
    expect(ok.statusCode).toBe(204);
    const missing = await app.inject({ method: "DELETE", url: `/v3/entities/${bob.publicId}` });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });

  it("history aggregates records, revisions, operations and source candidates", async () => {
    const { db, f, ctx, services, alice } = await setup();
    const fact = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "v1" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    await sql`update facts set status = 'published' where id = ${fact.id}`.execute(db);
    await services.facts.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      version: 1, value: { type: "string", value: "v2" }, updatedBy: f.userId,
    });
    await services.facts.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      reason: "retracted", updatedBy: f.userId,
    });
    const factHistory = await services.history.get(ctx, "fact", fact.publicId, {});
    expect(factHistory.targetType).toBe("fact");
    expect(factHistory.publishRecords.map((r) => r.action)).toEqual(["deprecate", "update"]);
    expect(factHistory.publishRecords[0]).toMatchObject({
      publicId: expect.any(String),
      targetPublicId: fact.publicId,
      actorType: "user",
      auto: false,
      policyHash: null,
    });
    expect(factHistory.revisions).toHaveLength(3);
    expect(factHistory.entityOperations).toEqual([]);
    expect(factHistory.sourceCandidates).toEqual([]);
    const limited = await services.history.get(ctx, "fact", fact.publicId, { limit: 1 });
    expect(limited.publishRecords).toHaveLength(1);
    expect(limited.revisions).toHaveLength(1);

    // Entity history surfaces merge/split operations touching the entity.
    const operation = await sql<{ id: string }>`
      insert into entity_operations (public_id, org_id, namespace_id, operation_type, idempotency_key, actor_id, reason)
      values ('op0000000001', ${f.orgId}, ${f.namespaceId}, 'merge', 'idem-1', ${f.userId}, 'dedupe')
      returning id
    `.execute(db);
    await sql`
      insert into entity_operation_changes (operation_id, target_type, target_id, target_public_id, change_action, before_version, after_version)
      values (${Number(operation.rows[0]!.id)}, 'entity', ${alice.id}, ${alice.publicId}, 'merged_into', 1, 2)
    `.execute(db);
    const entityHistory = await services.history.get(ctx, "entity", alice.publicId, {});
    expect(entityHistory.publishRecords).toEqual([]);
    expect(entityHistory.revisions).toEqual([]);
    expect(entityHistory.entityOperations).toHaveLength(1);
    expect(entityHistory.entityOperations[0]).toMatchObject({
      publicId: "op0000000001",
      operationType: "merge",
      changeAction: "merged_into",
      beforeVersion: 1,
      afterVersion: 2,
      revertStatus: "pending",
    });
  });

  it("history stays readable for deleted objects via the latest publish record", async () => {
    const { f, ctx, services } = await setup();
    const bob = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob",
      properties: { name: "Bob" }, createdBy: f.userId, status: "published",
    });
    await services.entities.delete({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: bob.publicId, actorId: f.userId,
    });
    expect(await services.history.resolveNamespace(f.orgId, "entity", bob.publicId)).toBe(f.namespaceId);
    const history = await services.history.get(ctx, "entity", bob.publicId, {});
    expect(history.publishRecords.map((r) => r.action)).toEqual(["delete"]);
    expect(history.revisions).toEqual([]);
    expect(await services.history.resolveNamespace(f.orgId, "entity", "nonexistent0")).toBeUndefined();
  });

  it("history enforces namespace isolation and object ACL", async () => {
    const { db, f, ctx, authority, services, alice } = await setup();
    const other = await createBoundGraph(db, { orgId: f.orgId });
    // Bind the reader role for the other namespace, then issue its context from
    // the SAME authority the history service verifies with (contexts are
    // authority-private; a foreign context fails closed with 403, not 404).
    await spaceReader(db, other);
    const otherCtx = await authority.issue({
      caller: { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0 },
      namespaceId: other.namespaceId,
      resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
    });
    await expect(services.history.get(otherCtx, "entity", alice.publicId, {})).rejects.toMatchObject({
      code: "not_found", status: 404,
    });
    await grantAcl(db, {
      orgId: f.orgId, namespaceId: f.namespaceId, resourceType: "entity",
      resourceId: alice.id, userId: f.userId, effect: "deny",
    });
    await expect(services.history.get(ctx, "entity", alice.publicId, {})).rejects.toMatchObject({
      code: "not_found", status: 404,
    });
  });

  it("history routes validate limit and serialize the contracts response", async () => {
    const { f, authority, services, alice } = await setup();
    const app = server();
    registerHistoryRoutes(app, {
      history: services.history,
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => ({ orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0, kind: "user" as const }),
      },
      authorizer: allowed,
      authority,
    });
    const ok = await app.inject({ method: "GET", url: `/v3/entities/${alice.publicId}/history` });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      target_type: "entity",
      target_public_id: alice.publicId,
      publish_records: [],
      revisions: [],
      entity_operations: [],
      source_candidates: [],
    });
    for (const limit of ["0", "201", "abc"]) {
      const bad = await app.inject({ method: "GET", url: `/v3/entities/${alice.publicId}/history?limit=${limit}` });
      expect(bad.statusCode).toBe(400);
    }
    const missing = await app.inject({ method: "GET", url: "/v3/entities/nonexistent0/history" });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });

  it("restore applies the before-snapshot onto the existing row with version+1", async () => {
    const { db, f, services, alice } = await setup();
    await services.entities.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      name: "Alicia", properties: { name: "Alicia" }, updatedBy: f.userId,
    });
    const [updateRecord] = await recordsFor(db, "entity", alice.id);
    const outcome = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: updateRecord!.public_id,
      actorId: f.userId, actorType: "user", reason: "undo",
    });
    expect(outcome.status).toBe("restored");
    if (outcome.status !== "restored") return;
    expect(outcome.targetType).toBe("entity");
    expect(outcome.targetPublicId).toBe(alice.publicId);
    expect(outcome.version).toBe(3);
    expect(outcome.record.action).toBe("restore");
    expect(outcome.record.restoredFromPublicId).toBe(updateRecord!.public_id);
    expect(outcome.record.snapshotBefore).toMatchObject({ name: "Alicia", version: 2 });
    expect(outcome.record.snapshotAfter).toMatchObject({ name: "Alice", version: 3 });
    const current = await services.entities.get(f.orgId, alice.publicId);
    expect(current.canonicalName).toBe("Alice");
    expect(current.version).toBe(3);
    // Old records are untouched.
    const records = await recordsFor(db, "entity", alice.id);
    expect(records.map((r) => r.action)).toEqual(["update", "restore"]);
    expect(records[0]!.snapshot_after).toMatchObject({ name: "Alicia" });
  });

  it("restore recreates a deleted row with the same public id and copies evidence", async () => {
    const { db, f, services } = await setup();
    const classId = await personClassId(db);
    const published = await services.writer.publish({
      orgId: f.orgId, namespaceId: f.namespaceId, createdBy: f.userId,
      targetType: "entity",
      payload: { class_id: classId, name: "Bob", properties: { name: "Bob" } },
      confidence: null,
    });
    if (published.status !== "published") throw new Error("publish failed");
    const evidence = await seedEvidenceLink(db, f, "entity", { id: published.targetId, publicId: published.publicId });
    const evidenceId = Number(
      (await sql<{ id: string }>`select id from evidences where public_id = ${evidence.evidencePublicId}`.execute(db)).rows[0]!.id,
    );
    const source = await insertPublishRecord(db, f, {
      targetType: "entity", targetId: published.targetId, targetPublicId: published.publicId,
      version: published.version, action: "publish",
      snapshotAfter: published.snapshotAfter, eovId: f.eovId, evidenceIds: [evidenceId],
    });
    await services.entities.delete({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: published.publicId, actorId: f.userId,
    });
    const outcome = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: source.publicId, actorId: f.userId, actorType: "user", reason: "undelete",
    });
    expect(outcome.status).toBe("restored");
    if (outcome.status !== "restored") return;
    expect(outcome.targetPublicId).toBe(published.publicId);
    expect(outcome.version).toBe(2);
    expect(outcome.record.restoredFromPublicId).toBe(source.publicId);
    expect(outcome.record.snapshotBefore).toBeNull();
    const recreated = await sql<{ id: string; version: number; status: string }>`
      select id, version, status from entities where public_id = ${published.publicId}
    `.execute(db);
    expect(recreated.rows[0]).toMatchObject({ version: 2, status: "published" });
    const newId = Number(recreated.rows[0]!.id);
    expect(newId).not.toBe(published.targetId);
    const links = await sql<{ evidence_id: string }>`
      select evidence_id from evidence_links where target_type = 'entity' and target_id = ${newId}
    `.execute(db);
    expect(links.rows.map((r) => Number(r.evidence_id))).toEqual([evidenceId]);
    const outbox = await sql<{ event_type: string }>`
      select event_type from outbox_events
      where aggregate_type = 'entity' and aggregate_id = ${String(newId)}
    `.execute(db);
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["entity.created"]);
  });

  it("restore reports snapshot_unavailable for legacy records and not_found across orgs", async () => {
    const { db, f, services, alice } = await setup();
    const legacy = await insertPublishRecord(db, f, {
      targetType: "entity", targetId: alice.id, targetPublicId: alice.publicId,
      version: 1, action: "publish",
    });
    expect(
      await services.restorer.restore({
        orgId: f.orgId, recordPublicId: legacy.publicId, actorId: f.userId, actorType: "user", reason: "",
      }),
    ).toMatchObject({ status: "snapshot_unavailable" });
    expect(
      await services.restorer.restore({
        orgId: f.orgId, recordPublicId: "nonexistent0", actorId: f.userId, actorType: "user", reason: "",
      }),
    ).toMatchObject({ status: "not_found" });
    expect(
      await services.restorer.restore({
        orgId: f.orgId + 999, recordPublicId: legacy.publicId, actorId: f.userId, actorType: "user", reason: "",
      }),
    ).toMatchObject({ status: "not_found" });
  });

  it("restore validation failure rolls back everything", async () => {
    const { db, f, services, alice } = await setup();
    const snapshot: GraphObjectSnapshot = {
      schema_version: 1,
      target_type: "entity",
      public_id: alice.publicId,
      class_id: 99999999,
      class_key: "nonexistent",
      name: "Alice",
      properties: { name: "Alice" },
      visibility: "space",
      status: "published",
      version: 1,
      confidence: null,
      merged_into: null,
      effective_ontology_version_id: null,
      aliases: [],
    };
    const source = await insertPublishRecord(db, f, {
      targetType: "entity", targetId: alice.id, targetPublicId: alice.publicId,
      version: 1, action: "publish", snapshotAfter: snapshot,
    });
    const outcome = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: source.publicId, actorId: f.userId, actorType: "user", reason: "",
    });
    expect(outcome.status).toBe("invalid");
    if (outcome.status !== "invalid") return;
    expect(outcome.errors.length).toBeGreaterThan(0);
    expect((await recordsFor(db, "entity", alice.id)).map((r) => r.action)).toEqual(["publish"]);
    expect((await services.entities.get(f.orgId, alice.publicId)).version).toBe(1);
  });

  it("restore conflicts roll back: a live duplicate relation blocks restoration", async () => {
    const { db, f, services, alice } = await setup();
    const acme = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Organization", name: "Acme",
      properties: { name: "Acme" }, createdBy: f.userId, status: "published",
    });
    const relation = await seedRelation(db, f, alice, acme);
    const deprecated = await services.writer.deprecate({
      orgId: f.orgId, namespaceId: f.namespaceId, targetType: "relation",
      targetPublicId: relation.publicId, actorId: f.userId, reason: "cleanup",
    });
    const source = await insertPublishRecord(db, f, {
      targetType: "relation", targetId: relation.id, targetPublicId: relation.publicId,
      version: deprecated!.version, action: "deprecate",
      snapshotBefore: deprecated!.snapshotBefore, snapshotAfter: deprecated!.snapshotAfter, eovId: f.eovId,
    });
    await seedRelation(db, f, alice, acme); // live duplicate of the same triple
    const outcome = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: source.publicId, actorId: f.userId, actorType: "user", reason: "",
    });
    expect(outcome.status).toBe("conflict");
    const row = await sql<{ status: string; version: number }>`
      select status, version from relations where id = ${relation.id}
    `.execute(db);
    expect(row.rows[0]).toMatchObject({ status: "deprecated", version: 2 });
    expect((await recordsFor(db, "relation", relation.id)).map((r) => r.action)).toEqual(["deprecate"]);
  });

  it("fact restore appends a restore revision and emits fact.updated", async () => {
    const { db, f, services, alice } = await setup();
    const fact = await services.facts.create({
      orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id,
      predicate: "description", value: { type: "string", value: "v1" },
      validFrom: new Date(T0), createdBy: f.userId,
    });
    await sql`update facts set status = 'published' where id = ${fact.id}`.execute(db);
    await services.facts.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: fact.publicId,
      version: 1, value: { type: "string", value: "v2" }, updatedBy: f.userId,
    });
    const [updateRecord] = await recordsFor(db, "fact", fact.id);
    const outcome = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: updateRecord!.public_id, actorId: f.userId, actorType: "user", reason: "undo",
    });
    expect(outcome.status).toBe("restored");
    if (outcome.status !== "restored") return;
    expect(outcome.version).toBe(3);
    const revisions = await sql<{ version: number; change_kind: string }>`
      select version, change_kind from fact_revisions where fact_id = ${fact.id} order by version
    `.execute(db);
    expect(revisions.rows).toEqual([
      { version: 1, change_kind: "publish" },
      { version: 2, change_kind: "update" },
      { version: 3, change_kind: "restore" },
    ]);
    const value = await sql<{ text_value: string }>`
      select text_value from fact_values where fact_id = ${fact.id}
    `.execute(db);
    expect(value.rows[0]!.text_value).toBe("v1");
    const outbox = await sql<{ event_type: string; payload: Record<string, unknown> }>`
      select event_type, payload from outbox_events
      where aggregate_type = 'fact' and aggregate_id = ${String(fact.id)} order by id
    `.execute(db);
    expect(outbox.rows.at(-1)).toMatchObject({
      event_type: "fact.updated",
      payload: { version: 3, change_kind: "restore" },
    });
  });

  it("graph review config persists through update and defaults off", async () => {
    const { db, f } = await setup();
    const graphTransactions: GraphTransactions = {
      run: (fn) =>
        withTransaction(db, (trx) =>
          fn({
            graphs: new PostgresGraphRepository(trx),
            ontologies: new PostgresOntologyRepository(trx),
            entities: new PostgresEntityRepository(trx),
            relations: new PostgresRelationRepository(trx),
            binding: new PostgresEovBindingRepository(trx, new PostgresOutboxWriter()),
          }),
        ),
    };
    const graphs = new GraphService(new PostgresGraphRepository(db), graphTransactions);
    const initial = await graphs.get(f.orgId, f.graphPublicId);
    expect(initial.preventSelfReview).toBe(false);
    expect(initial.requireReviewerRole).toBe("manager");
    const updated = await graphs.update(f.orgId, f.graphPublicId, {
      preventSelfReview: true,
      requireReviewerRole: "owner",
    });
    expect(updated.preventSelfReview).toBe(true);
    expect(updated.requireReviewerRole).toBe("owner");
    const reloaded = await graphs.get(f.orgId, f.graphPublicId);
    expect(reloaded.preventSelfReview).toBe(true);
    expect(reloaded.requireReviewerRole).toBe("owner");
    const directory = await createGraphDirectory(db).find(f.orgId, f.graphPublicId);
    expect(directory).toMatchObject({ preventSelfReview: true, requireReviewerRole: "owner" });
  });

  it("restore rejects malformed, future-version and mismatched snapshots without writing", async () => {
    const { db, f, services, alice } = await setup();
    const classId = await personClassId(db);
    const valid: GraphObjectSnapshot = {
      schema_version: 1,
      target_type: "entity",
      public_id: alice.publicId,
      class_id: classId,
      class_key: "person",
      name: "Alice",
      properties: { name: "Alice" },
      visibility: "space",
      status: "published",
      version: 1,
      confidence: null,
      merged_into: null,
      effective_ontology_version_id: null,
      aliases: [],
    };
    const missingAliases: Record<string, unknown> = { ...valid };
    delete missingAliases.aliases;
    const variants: Array<{ label: string; snapshot: unknown }> = [
      { label: "malformed", snapshot: missingAliases },
      { label: "future schema_version", snapshot: { ...valid, schema_version: 2 } },
      { label: "public_id mismatch", snapshot: { ...valid, public_id: "someoneelse0" } },
      {
        label: "target_type mismatch",
        snapshot: {
          schema_version: 1, target_type: "relation", public_id: alice.publicId,
          relation_type_id: 1, relation_key: "employed_by",
          subject_public_id: alice.publicId, object_public_id: alice.publicId,
          properties: {}, valid_from: T0, valid_to: null,
          visibility: "space", status: "published", version: 1, confidence: null,
          effective_ontology_version_id: null,
        },
      },
    ];
    for (const variant of variants) {
      const source = await insertPublishRecord(db, f, {
        targetType: "entity", targetId: alice.id, targetPublicId: alice.publicId,
        version: 1, action: "update",
        snapshotAfter: variant.snapshot as GraphObjectSnapshot,
      });
      expect(
        await services.restorer.restore({
          orgId: f.orgId, recordPublicId: source.publicId, actorId: f.userId, actorType: "user", reason: "",
        }),
        variant.label,
      ).toMatchObject({ status: "snapshot_unavailable" });
    }
    // Zero writes: only the inserted source records exist and the row is untouched.
    const records = await recordsFor(db, "entity", alice.id);
    expect(records).toHaveLength(variants.length);
    expect(records.every((r) => r.action === "update")).toBe(true);
    expect((await services.entities.get(f.orgId, alice.publicId)).version).toBe(1);
  });

  it("restore syncs snapshot aliases on an existing entity", async () => {
    const { db, f, services, alice } = await setup();
    const alias = await services.entities.addAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      alias: "Al", updatedBy: f.userId,
    });
    await services.entities.removeAlias({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      aliasPublicId: alias.publicId, updatedBy: f.userId,
    });
    const [addRecord, removeRecord] = await recordsFor(db, "entity", alice.id);
    expect(removeRecord!.snapshot_before).toMatchObject({ aliases: [{ alias: "Al" }] });
    const outcome = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: removeRecord!.public_id,
      actorId: f.userId, actorType: "user", reason: "undo removal",
    });
    expect(outcome.status).toBe("restored");
    if (outcome.status !== "restored") return;
    expect(outcome.version).toBe(2);
    expect(outcome.record.snapshotAfter).toMatchObject({ aliases: [{ alias: "Al", source: "manual" }] });
    const restoredAliases = await sql<{ alias: string }>`
      select alias from entity_aliases where entity_id = ${alice.id}
    `.execute(db);
    expect(restoredAliases.rows.map((r) => r.alias)).toEqual(["Al"]);
    // Restoring the add record removes the alias again (extras are deleted).
    const back = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: addRecord!.public_id,
      actorId: f.userId, actorType: "user", reason: "undo add",
    });
    expect(back.status).toBe("restored");
    expect(
      await sql`select id from entity_aliases where entity_id = ${alice.id}`.execute(db),
    ).toMatchObject({ rows: [] });
  });

  it("restore conflicts when a snapshot alias is held by another entity", async () => {
    const { db, f, services, alice } = await setup();
    const bob = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob",
      properties: { name: "Bob" }, createdBy: f.userId, status: "published",
      aliases: ["Shared"],
    });
    const classId = await personClassId(db);
    const snapshot: GraphObjectSnapshot = {
      schema_version: 1, target_type: "entity", public_id: alice.publicId,
      class_id: classId, class_key: "person", name: "Alice", properties: { name: "Alice" },
      visibility: "space", status: "published", version: 1, confidence: null,
      merged_into: null, effective_ontology_version_id: null,
      aliases: [{ alias: "Shared", source: "manual" }],
    };
    const source = await insertPublishRecord(db, f, {
      targetType: "entity", targetId: alice.id, targetPublicId: alice.publicId,
      version: 1, action: "update", snapshotBefore: snapshot,
    });
    const outcome = await services.restorer.restore({
      orgId: f.orgId, recordPublicId: source.publicId, actorId: f.userId, actorType: "user", reason: "",
    });
    expect(outcome).toMatchObject({ status: "conflict", reason: "entity_alias_conflict" });
    expect((await recordsFor(db, "entity", alice.id)).map((r) => r.action)).toEqual(["update"]);
    expect((await services.entities.get(f.orgId, alice.publicId)).version).toBe(1);
    expect(
      await sql`
        select entity_id from entity_aliases
        where namespace_id = ${f.namespaceId} and normalized_alias = 'shared'
      `.execute(db),
    ).toMatchObject({ rows: [{ entity_id: String(bob.id) }] });
  });

  it("entity delete is blocked by resolution, merge and split audit references", async () => {
    const { db, f, services, alice } = await setup();
    const bob = await services.entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob",
      properties: { name: "Bob" }, createdBy: f.userId, status: "published",
    });
    const del = () =>
      services.entities.delete({
        orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId, actorId: f.userId,
      });
    const [a, b] = alice.id < bob.id ? [alice.id, bob.id] : [bob.id, alice.id];
    await sql`
      insert into resolution_candidates (public_id, org_id, namespace_id, entity_a, entity_b, score, method)
      values ('rc0000000001', ${f.orgId}, ${f.namespaceId}, ${a}, ${b}, 0.9, 'name')
    `.execute(db);
    await expect(del()).rejects.toMatchObject({
      code: "object_in_use", status: 409, details: { resolution_candidates: 1 },
    });
    await sql`delete from resolution_candidates where public_id = 'rc0000000001'`.execute(db);

    await sql`
      insert into entity_merges (public_id, org_id, namespace_id, canonical_id, merged_id, merged_by, reason)
      values ('em0000000001', ${f.orgId}, ${f.namespaceId}, ${bob.id}, ${alice.id}, ${f.userId}, 'dedupe')
    `.execute(db);
    await expect(del()).rejects.toMatchObject({
      code: "object_in_use", status: 409, details: { entity_merges: 1 },
    });
    await sql`delete from entity_merges where public_id = 'em0000000001'`.execute(db);

    await sql`
      insert into entity_splits (public_id, org_id, namespace_id, source_entity_id, split_ids, operator, reason)
      values ('es0000000001', ${f.orgId}, ${f.namespaceId}, ${alice.id}, ${[bob.id]}::bigint[], ${f.userId}, 'split')
    `.execute(db);
    await expect(del()).rejects.toMatchObject({
      code: "object_in_use", status: 409, details: { entity_splits: 1 },
    });
    await sql`delete from entity_splits where public_id = 'es0000000001'`.execute(db);

    // With the audit rows gone the delete succeeds.
    await del();
    expect(await sql`select id from entities where id = ${alice.id}`.execute(db)).toMatchObject({ rows: [] });
  });

  it("snapshots of legacy active rows satisfy the contracts snapshot schema", async () => {
    const { db, f, services, alice } = await setup();
    await sql`update entities set status = 'active' where id = ${alice.id}`.execute(db);
    await services.entities.update({
      orgId: f.orgId, namespaceId: f.namespaceId, publicId: alice.publicId,
      name: "Alicia", properties: { name: "Alicia" }, updatedBy: f.userId,
    });
    const [record] = await recordsFor(db, "entity", alice.id);
    expect(record!.snapshot_before).toMatchObject({ status: "active" });
    expect(graphObjectSnapshotSchema.safeParse(record!.snapshot_before).success).toBe(true);
    expect(graphObjectSnapshotSchema.safeParse(record!.snapshot_after).success).toBe(true);
  });
});
