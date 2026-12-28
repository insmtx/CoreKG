import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import {
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type ImportModelGateway,
} from "@corekg/framework";
import { graphExportDocumentSchema } from "@corekg/contracts";
import { EntityService } from "../src/application/entity-service.js";
import { EventService } from "../src/application/event-service.js";
import { FactService } from "../src/application/fact-service.js";
import { GraphBulkService } from "../src/application/graph-bulk-service.js";
import { GraphExportService, graphExportCsv } from "../src/application/graph-export-service.js";
import { GraphImportService } from "../src/application/graph-import-service.js";
import { GraphPathService } from "../src/application/graph-path-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { RelationService } from "../src/application/relation-service.js";
import { graphImportItemsFromExport } from "../src/domain/graph-import.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEovBindingRepository } from "../src/infrastructure/postgres-eov-binding.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresKnowledgeTransactions } from "../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../src/infrastructure/postgres-relation.repository.js";
import { createBoundGraph, createNamespaceInOrg, type BoundGraphFixture } from "./support/fixtures.js";
import { bindReadRole, dbAuthority, grantAcl } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";

const resourceTypes = ["space", "entity", "relation", "fact", "document", "passage", "evidence"] as const;

/** Space-read role + a context issued by the SAME authority that verifies it. */
async function readerCtx(db: Db, authority: ReturnType<typeof dbAuthority>, f: { orgId: number; namespaceId: number; userId: number }) {
  await bindReadRole(db, { orgId: f.orgId, namespaceId: f.namespaceId, userId: f.userId, resourceTypes: ["space"] });
  return authority.issue({
    caller: { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0 },
    namespaceId: f.namespaceId,
    resourceTypes: [...resourceTypes],
  });
}

async function setup(db: Db) {
  const f = await createBoundGraph(db);
  const outbox = new PostgresOutboxWriter();
  const graphs = new PostgresGraphRepository(db);
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    graphs,
  );
  const authority = dbAuthority(db);
  const entityRepo = new PostgresEntityRepository(db);
  const relationRepo = new PostgresRelationRepository(db);
  const factRepo = new PostgresFactRepository(db);
  const eventRepo = new PostgresEventRepository(db);
  const queryRepo = new PostgresGraphQueryRepository(db);
  const knowledgeTransactions = new PostgresKnowledgeTransactions(db, outbox);
  const entities = new EntityService(
    entityRepo,
    ontology,
    authority,
    new PostgresEntityTransactions(db, outbox),
    { relations: relationRepo, facts: factRepo },
  );
  const relations = new RelationService(
    relationRepo,
    entityRepo,
    ontology,
    authority,
    new PostgresRelationTransactions(db, outbox),
  );
  const facts = new FactService(factRepo, entityRepo, ontology, authority, knowledgeTransactions, queryRepo);
  const events = new EventService(eventRepo, entityRepo, ontology, authority, knowledgeTransactions, queryRepo);
  const paths = new GraphPathService(graphs, queryRepo, queryRepo, authority);
  const bulk = new GraphBulkService({ entities, relations, facts, events, entityRepo, relationRepo, factRepo, eventRepo });
  const exports = new GraphExportService(graphs, queryRepo, authority);
  const ctx = await readerCtx(db, authority, f);
  return { f, ctx, authority, ontology, entities, relations, facts, events, paths, bulk, exports, entityRepo };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function seedEntity(
  db: Db,
  s: Setup,
  name: string,
  className: string,
  opts: { visibility?: "space" | "restricted"; status?: string } = {},
) {
  const entity = await s.entities.create({
    orgId: s.f.orgId,
    namespaceId: s.f.namespaceId,
    class: className,
    name,
    properties: { name },
    createdBy: s.f.userId,
  });
  await sql`
    update entities set status = ${opts.status ?? "published"}, visibility = ${opts.visibility ?? "space"}
    where id = ${entity.id}
  `.execute(db);
  return entity;
}

async function seedRelation(
  db: Db,
  s: Setup,
  subjectId: number,
  relationType: string,
  objectId: number,
  opts: { validFrom?: Date; validTo?: Date | null; visibility?: "space" | "restricted" } = {},
) {
  const relation = await s.relations.create({
    orgId: s.f.orgId,
    namespaceId: s.f.namespaceId,
    subjectId,
    relationType,
    objectId,
    validFrom: opts.validFrom ?? new Date("2026-01-01T00:00:00Z"),
    ...(opts.validTo === undefined ? {} : { validTo: opts.validTo }),
    createdBy: s.f.userId,
  });
  await sql`
    update relations set status = 'published', visibility = ${opts.visibility ?? "space"}
    where id = ${relation.id}
  `.execute(db);
  return relation;
}

const pathInput = {
  maxDepth: 3,
  limit: 5,
  direction: "both" as const,
  edgeTypeId: null,
  asOf: null,
};

const subgraphInput = {
  depth: 2,
  direction: "both" as const,
  edgeTypeId: null,
  tagIds: undefined,
  asOf: null,
  limit: 200,
};

async function latestRecord(db: Db, targetPublicId: string) {
  const result = await sql<{
    action: string;
    snapshot_before: Record<string, unknown> | null;
    snapshot_after: Record<string, unknown> | null;
  }>`
    select action, snapshot_before, snapshot_after from publish_records
    where target_public_id = ${targetPublicId} order by id desc limit 1
  `.execute(db);
  return result.rows[0];
}

describeDb("graph explore (paths/subgraph/bulk/export)", () => {
  const getDb = useTestDb();

  it("paths and subgraph never traverse invisible intermediates", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const hidden = await seedEntity(db, s, "Hidden", "Person", { visibility: "restricted" });
    const bob = await seedEntity(db, s, "Bob", "Person");
    await seedRelation(db, s, alice.id, "RELATED_TO", hidden.id);
    await seedRelation(db, s, hidden.id, "RELATED_TO", bob.id);

    const result = await s.paths.paths(s.ctx, s.f.graphPublicId, {
      ...pathInput,
      from: alice.publicId,
      to: bob.publicId,
    });
    expect(result.paths).toEqual([]);
    expect(result.truncated).toBe(false);

    await expect(
      s.paths.paths(s.ctx, s.f.graphPublicId, { ...pathInput, from: alice.publicId, to: hidden.publicId }),
    ).rejects.toMatchObject({ status: 404, message: "node not found" });

    const subgraph = await s.paths.subgraph(s.ctx, s.f.graphPublicId, {
      ...subgraphInput,
      startIds: [alice.publicId],
    });
    expect(subgraph.nodes.map((node) => node.publicId)).toEqual([alice.publicId]);
    expect(subgraph.edges).toEqual([]);
    expect(subgraph.truncated).toBe(false);
  });

  it("denied entities stay invisible to paths and export", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const denied = await seedEntity(db, s, "Denied", "Organization");
    await grantAcl(db, {
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      resourceType: "entity",
      resourceId: denied.id,
      userId: s.f.userId,
      effect: "deny",
    });
    await seedRelation(db, s, alice.id, "EMPLOYED_BY", denied.id);

    await expect(
      s.paths.paths(s.ctx, s.f.graphPublicId, { ...pathInput, from: alice.publicId, to: denied.publicId }),
    ).rejects.toMatchObject({ status: 404 });
    const document = await s.exports.document(s.ctx, s.f.graphPublicId);
    expect(document.entities.map((item) => item.public_id)).toEqual([alice.publicId]);
    expect(document.relations).toEqual([]);
  });

  it("returns shortest paths first with full DTOs and honest truncation", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const acme = await seedEntity(db, s, "Acme", "Organization");
    const widget = await seedEntity(db, s, "Widget", "Product");
    await seedRelation(db, s, alice.id, "EMPLOYED_BY", acme.id, {
      validTo: new Date("2026-02-01T00:00:00Z"),
    });
    await seedRelation(db, s, acme.id, "OWNS", widget.id);
    await seedRelation(db, s, alice.id, "RELATED_TO", widget.id);

    const result = await s.paths.paths(s.ctx, s.f.graphPublicId, {
      ...pathInput,
      from: alice.publicId,
      to: widget.publicId,
    });
    expect(result.truncated).toBe(false);
    expect(result.paths.map((path) => path.length)).toEqual([1, 2]);
    expect(result.paths[1]?.nodes.map((node) => node.publicId)).toEqual([
      alice.publicId,
      acme.publicId,
      widget.publicId,
    ]);
    expect(result.paths[1]?.edges.map((edge) => edge.relationTypeName)).toEqual(["EMPLOYED_BY", "OWNS"]);

    const limited = await s.paths.paths(s.ctx, s.f.graphPublicId, {
      ...pathInput,
      limit: 1,
      from: alice.publicId,
      to: widget.publicId,
    });
    expect(limited.paths).toHaveLength(1);
    expect(limited.truncated).toBe(true);

    // Depth-cap paths signal truncation even when nothing deeper was returned.
    const capped = await s.paths.paths(s.ctx, s.f.graphPublicId, {
      ...pathInput,
      maxDepth: 1,
      from: alice.publicId,
      to: widget.publicId,
    });
    expect(capped.paths.map((path) => path.length)).toEqual([1]);
    expect(capped.truncated).toBe(true);

    const expired = await s.paths.paths(s.ctx, s.f.graphPublicId, {
      ...pathInput,
      asOf: new Date("2026-03-01T00:00:00Z"),
      from: alice.publicId,
      to: widget.publicId,
    });
    expect(expired.paths.map((path) => path.length)).toEqual([1]);

    const trivial = await s.paths.paths(s.ctx, s.f.graphPublicId, {
      ...pathInput,
      from: alice.publicId,
      to: alice.publicId,
    });
    expect(trivial).toEqual({
      paths: [{ nodes: [expect.objectContaining({ publicId: alice.publicId })], edges: [], length: 0 }],
      truncated: false,
    });
  });

  it("terminates on cycles and returns simple paths only", async () => {
    const db = getDb();
    const s = await setup(db);
    const a = await seedEntity(db, s, "A", "Person");
    const b = await seedEntity(db, s, "B", "Person");
    const c = await seedEntity(db, s, "C", "Person");
    await seedRelation(db, s, a.id, "RELATED_TO", b.id);
    await seedRelation(db, s, b.id, "RELATED_TO", c.id);
    await seedRelation(db, s, c.id, "RELATED_TO", a.id);

    const result = await s.paths.paths(s.ctx, s.f.graphPublicId, {
      ...pathInput,
      from: a.publicId,
      to: c.publicId,
    });
    // Direction both: the C->A edge traversed backwards (length 1) and
    // A->B->C (length 2); the cycle never repeats a node or an edge.
    expect(result.paths.map((path) => path.length)).toEqual([1, 2]);
    expect(result.truncated).toBe(false);
    for (const path of result.paths) {
      expect(new Set(path.nodes.map((node) => node.publicId)).size).toBe(path.nodes.length);
      expect(new Set(path.edges.map((edge) => edge.publicId)).size).toBe(path.edges.length);
      expect(path.nodes.length).toBe(path.edges.length + 1);
    }

    const subgraph = await s.paths.subgraph(s.ctx, s.f.graphPublicId, {
      ...subgraphInput,
      depth: 3,
      startIds: [a.publicId],
    });
    expect(subgraph.nodes).toHaveLength(3);
    expect(subgraph.edges).toHaveLength(3);
    expect(subgraph.truncated).toBe(false);
  });

  it("subgraph tag filter restricts seeds and traversal; limit counts visible nodes", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const acme = await seedEntity(db, s, "Acme", "Organization");
    const widget = await seedEntity(db, s, "Widget", "Product");
    await seedRelation(db, s, alice.id, "EMPLOYED_BY", acme.id);
    await seedRelation(db, s, acme.id, "OWNS", widget.id);
    const personId = (await s.ontology.resolveClass(s.f.namespaceId, { name: "Person" }))!.classId;
    const organizationId = (await s.ontology.resolveClass(s.f.namespaceId, { name: "Organization" }))!.classId;

    const personsOnly = await s.paths.subgraph(s.ctx, s.f.graphPublicId, {
      ...subgraphInput,
      startIds: [alice.publicId],
      tagIds: [personId],
    });
    expect(personsOnly.nodes.map((node) => node.publicId)).toEqual([alice.publicId]);
    expect(personsOnly.edges).toEqual([]);

    // A start that does not match the tag filter is excluded entirely.
    const orgsOnly = await s.paths.subgraph(s.ctx, s.f.graphPublicId, {
      ...subgraphInput,
      startIds: [alice.publicId],
      tagIds: [organizationId],
    });
    expect(orgsOnly.nodes).toEqual([]);

    const twoClasses = await s.paths.subgraph(s.ctx, s.f.graphPublicId, {
      ...subgraphInput,
      startIds: [alice.publicId],
      tagIds: [personId, organizationId],
    });
    expect(twoClasses.nodes.map((node) => node.publicId)).toEqual([alice.publicId, acme.publicId]);
    expect(twoClasses.edges.map((edge) => edge.relationTypeName)).toEqual(["EMPLOYED_BY"]);
    expect(twoClasses.truncated).toBe(false);

    const limited = await s.paths.subgraph(s.ctx, s.f.graphPublicId, {
      ...subgraphInput,
      startIds: [alice.publicId],
      limit: 1,
    });
    expect(limited.nodes).toHaveLength(1);
    expect(limited.truncated).toBe(true);
    expect(limited.edges).toEqual([]);
  });

  it("blocks a class change that breaks a live relation and writes nothing", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const acme = await seedEntity(db, s, "Acme", "Organization");
    const employed = await seedRelation(db, s, alice.id, "EMPLOYED_BY", acme.id);

    await expect(
      s.entities.update({
        orgId: s.f.orgId,
        namespaceId: s.f.namespaceId,
        publicId: alice.publicId,
        class: "Organization",
        updatedBy: s.f.userId,
      }),
    ).rejects.toMatchObject({
      code: "class_change_blocked",
      status: 409,
      details: {
        affected: [
          { target_type: "relation", public_id: employed.publicId, reasons: expect.any(Array) },
        ],
      },
    });
    const row = await s.entityRepo.findByPublicId(s.f.orgId, alice.publicId);
    expect(row?.classKey).toBe("person");
    expect(row?.version).toBe(alice.version);
    expect(await latestRecord(db, alice.publicId)).toBeUndefined();
  });

  it("blocks a class change that breaks a published fact", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    // "age" is not an Organization property under the bound platform ontology.
    const fact = await s.facts.create({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      subjectId: alice.id,
      predicate: "name",
      value: { type: "string", value: "Alice" },
      createdBy: s.f.userId,
    });
    await sql`update facts set status = 'published', predicate = 'age' where id = ${fact.id}`.execute(db);

    await expect(
      s.entities.update({
        orgId: s.f.orgId,
        namespaceId: s.f.namespaceId,
        publicId: alice.publicId,
        class: "Organization",
        updatedBy: s.f.userId,
      }),
    ).rejects.toMatchObject({
      code: "class_change_blocked",
      status: 409,
      details: {
        affected: [{ target_type: "fact", public_id: fact.publicId, reasons: expect.any(Array) }],
      },
    });
  });

  it("applies a compatible class change with an update publish record", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");

    const updated = await s.entities.update({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      publicId: alice.publicId,
      class: "organization",
      updatedBy: s.f.userId,
    });
    expect(updated.className).toBe("Organization");
    expect(updated.classKey).toBe("organization");
    const record = await latestRecord(db, alice.publicId);
    expect(record?.action).toBe("update");
    expect(record?.snapshot_before?.["class_key"]).toBe("person");
    expect(record?.snapshot_after?.["class_key"]).toBe("organization");
    const outbox = await sql<{ count: string }>`
      select count(*)::text as count from outbox_events
      where aggregate_type = 'entity' and aggregate_id = ${String(alice.id)} and event_type = 'entity.updated'
    `.execute(db);
    expect(Number(outbox.rows[0]!.count)).toBeGreaterThan(0);
  });

  it("visibility patches write publish records and hide the row from reads", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");

    await s.entities.update({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      publicId: alice.publicId,
      visibility: "restricted",
      updatedBy: s.f.userId,
    });
    const record = await latestRecord(db, alice.publicId);
    expect(record?.action).toBe("update");
    expect(record?.snapshot_after?.["visibility"]).toBe("restricted");

    const document = await s.exports.document(s.ctx, s.f.graphPublicId);
    expect(document.entities).toEqual([]);
    await expect(
      s.paths.paths(s.ctx, s.f.graphPublicId, { ...pathInput, from: alice.publicId, to: alice.publicId }),
    ).rejects.toMatchObject({ status: 404 });

    await s.entities.update({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      publicId: alice.publicId,
      visibility: "space",
      updatedBy: s.f.userId,
    });
    const restored = await s.exports.document(s.ctx, s.f.graphPublicId);
    expect(restored.entities.map((item) => item.public_id)).toEqual([alice.publicId]);
  });

  it("bulk deprecate defaults to all-or-nothing; partial reports per item", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const base = {
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      op: "deprecate" as const,
      targetType: "entity" as const,
      actorId: s.f.userId,
    };

    await expect(
      s.bulk.execute({ ...base, ids: [alice.publicId, "missing00000"] }),
    ).rejects.toMatchObject({
      code: "bulk_blocked",
      status: 409,
      details: { failed: [{ public_id: "missing00000", code: "not_found" }] },
    });
    expect((await s.entityRepo.findByPublicId(s.f.orgId, alice.publicId))?.status).toBe("published");
    expect(await latestRecord(db, alice.publicId)).toBeUndefined();

    const partial = await s.bulk.execute({ ...base, ids: [alice.publicId, "missing00000"], mode: "partial" });
    expect(partial.succeeded).toEqual([alice.publicId]);
    expect(partial.failed).toEqual([
      { publicId: "missing00000", code: "not_found", message: "entity not found", affected: [] },
    ]);
    expect((await s.entityRepo.findByPublicId(s.f.orgId, alice.publicId))?.status).toBe("deprecated");
    const record = await latestRecord(db, alice.publicId);
    expect(record?.action).toBe("deprecate");
    expect(record?.snapshot_before?.["status"]).toBe("published");
    expect(record?.snapshot_after?.["status"]).toBe("deprecated");

    // Idempotent re-run: success without a second record.
    const again = await s.bulk.execute({ ...base, ids: [alice.publicId] });
    expect(again.succeeded).toEqual([alice.publicId]);
    const records = await sql<{ count: string }>`
      select count(*)::text as count from publish_records
      where target_public_id = ${alice.publicId} and action = 'deprecate'
    `.execute(db);
    expect(Number(records.rows[0]!.count)).toBe(1);
  });

  it("bulk delete precheck blocks referenced entities and hard-deletes clean ones", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const acme = await seedEntity(db, s, "Acme", "Organization");
    const bob = await seedEntity(db, s, "Bob", "Person");
    await seedRelation(db, s, alice.id, "EMPLOYED_BY", acme.id);
    const base = {
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      op: "delete" as const,
      targetType: "entity" as const,
      actorId: s.f.userId,
    };

    const preview = await s.bulk.preview({ ...base, ids: [alice.publicId, bob.publicId] });
    expect(preview.items[0]).toMatchObject({ publicId: alice.publicId, executable: false, code: "object_in_use" });
    expect(preview.items[0]?.message).toContain("relations: 1");
    expect(preview.items[1]).toMatchObject({ publicId: bob.publicId, executable: true });

    await expect(s.bulk.execute({ ...base, ids: [alice.publicId, bob.publicId] })).rejects.toMatchObject({
      code: "bulk_blocked",
      status: 409,
    });
    expect(await s.entityRepo.findByPublicId(s.f.orgId, bob.publicId)).toBeDefined();

    const done = await s.bulk.execute({ ...base, ids: [bob.publicId] });
    expect(done).toEqual({ succeeded: [bob.publicId], failed: [] });
    expect(await s.entityRepo.findByPublicId(s.f.orgId, bob.publicId)).toBeUndefined();
    const record = await latestRecord(db, bob.publicId);
    expect(record?.action).toBe("delete");
    expect(record?.snapshot_after).toBeNull();
  });

  it("bulk fact/event deprecate and delete go through their services", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const fact = await s.facts.create({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      subjectId: alice.id,
      predicate: "name",
      value: { type: "string", value: "Alice" },
      createdBy: s.f.userId,
    });
    const event = await s.events.create({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      subjectId: alice.id,
      eventType: "joined",
      occurredAt: new Date("2026-01-01T00:00:00Z"),
      createdBy: s.f.userId,
    });
    await sql`update facts set status = 'published' where id = ${fact.id}`.execute(db);
    await sql`update events set status = 'published' where id = ${event.id}`.execute(db);
    const scope = { orgId: s.f.orgId, namespaceId: s.f.namespaceId, actorId: s.f.userId };

    const deprecated = await s.bulk.execute({ ...scope, op: "deprecate", targetType: "fact", ids: [fact.publicId] });
    expect(deprecated.succeeded).toEqual([fact.publicId]);
    expect((await latestRecord(db, fact.publicId))?.action).toBe("deprecate");

    const removed = await s.bulk.execute({ ...scope, op: "delete", targetType: "event", ids: [event.publicId] });
    expect(removed.succeeded).toEqual([event.publicId]);
    expect((await latestRecord(db, event.publicId))?.action).toBe("delete");
  });

  it("exports only published readable rows and round-trips through triple import", async () => {
    const db = getDb();
    const s = await setup(db);
    const alice = await seedEntity(db, s, "Alice", "Person");
    const acme = await seedEntity(db, s, "Acme", "Organization");
    await seedEntity(db, s, "Hidden", "Person", { visibility: "restricted" });
    await seedEntity(db, s, "Draft", "Person", { status: "proposed" });
    await seedEntity(db, s, "Gone", "Person", { status: "deprecated" });
    const employed = await seedRelation(db, s, alice.id, "EMPLOYED_BY", acme.id);
    await seedRelation(db, s, alice.id, "RELATED_TO", acme.id, { visibility: "restricted" });
    const fact = await s.facts.create({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      subjectId: alice.id,
      predicate: "name",
      value: { type: "string", value: "Alice" },
      createdBy: s.f.userId,
    });
    const event = await s.events.create({
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      subjectId: alice.id,
      eventType: "joined",
      occurredAt: new Date("2026-01-01T00:00:00Z"),
      createdBy: s.f.userId,
    });
    await sql`update facts set status = 'published' where id = ${fact.id}`.execute(db);
    await sql`update events set status = 'published' where id = ${event.id}`.execute(db);

    const document = graphExportDocumentSchema.parse(await s.exports.document(s.ctx, s.f.graphPublicId));
    expect(document.entities.map((item) => item.public_id)).toEqual(
      [alice.publicId, acme.publicId].sort(),
    );
    expect(document.relations.map((item) => item.public_id)).toEqual([employed.publicId]);
    expect(document.facts.map((item) => item.public_id)).toEqual([fact.publicId]);
    expect(document.events.map((item) => item.public_id)).toEqual([event.publicId]);
    expect(JSON.stringify(document)).not.toContain('"id":');
    expect(document.ontologies.inherited_refs.length).toBeGreaterThan(0);
    expect(document.ontologies.inherited_refs.some((ref) => ref.layer === "platform")).toBe(true);

    const csv = graphExportCsv(document);
    expect(csv).toBe(
      "subject,subject_class,relation,object,object_class\n" +
        "Alice,Person,EMPLOYED_BY,Acme,Organization\n",
    );

    // Unbound graphs export an empty inherited_refs list (one graph per
    // namespace, so the unbound graph gets its own namespace in the same org).
    const unboundNs = await createNamespaceInOrg(db, s.f.orgId);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const unboundOntology = await sql<{ id: string }>`
      insert into ontologies (public_id, layer, org_id, name, version)
      values (${`unbont${suffix}`}, 'customer', ${s.f.orgId}, 'unbound', 1) returning id
    `.execute(db);
    const unbound = await sql<{ public_id: string }>`
      insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, created_by)
      values (${`unbg${suffix}`}, ${s.f.orgId}, ${unboundNs.namespaceId}, ${Number(unboundOntology.rows[0]!.id)}, 'unbound', ${s.f.userId})
      returning public_id
    `.execute(db);
    const unboundCtx = await readerCtx(db, s.authority, {
      orgId: s.f.orgId,
      namespaceId: unboundNs.namespaceId,
      userId: s.f.userId,
    });
    const unboundDoc = await s.exports.document(unboundCtx, unbound.rows[0]!.public_id);
    expect(unboundDoc.ontologies.inherited_refs).toEqual([]);

    // Re-import into a second graph bound to the same platform template.
    // Triple import cannot create entities of classes with required properties
    // (platform `name`), so the endpoints are seeded first; the round-trip
    // still exercises mapper -> validation -> relation creation -> re-export.
    const target: BoundGraphFixture = await createBoundGraph(db);
    for (const [name, className] of [["Alice", "Person"], ["Acme", "Organization"]] as const) {
      const entity = await s.entities.create({
        orgId: target.orgId,
        namespaceId: target.namespaceId,
        class: className,
        name,
        properties: { name },
        createdBy: target.userId,
      });
      await sql`update entities set status = 'published' where id = ${entity.id}`.execute(db);
    }
    const outbox = new PostgresOutboxWriter();
    const imports = new GraphImportService({
      transactions: {
        run: (fn) =>
          withTransaction(db, (trx) =>
            fn({
              graphs: new PostgresGraphRepository(trx),
              ontologies: new PostgresOntologyRepository(trx),
              entities: new PostgresEntityRepository(trx),
              relations: new PostgresRelationRepository(trx),
              binding: new PostgresEovBindingRepository(trx, outbox),
            }),
          ),
      },
      gateway: {} as ImportModelGateway,
    });
    const items = graphImportItemsFromExport(document);
    expect(items).toEqual([
      { subject: "Alice", subject_class: "Person", relation: "EMPLOYED_BY", object: "Acme", object_class: "Organization" },
    ]);
    const created = await imports.bulkCreate({
      orgId: target.orgId,
      graphPublicId: target.graphPublicId,
      actorId: target.userId,
      items,
    });
    expect(created.created).toBe(1);
    // Endpoints already existed, so no new nodes were created by the import.
    expect(created.node_ids).toEqual([]);
    const targetCtx = await readerCtx(db, s.authority, target);
    const reexport = await s.exports.document(targetCtx, target.graphPublicId);
    expect(reexport.relations).toHaveLength(1);
    expect(reexport.relations[0]).toMatchObject({ type: "EMPLOYED_BY" });
    expect(reexport.entities.map((item) => item.name).sort()).toEqual(["Acme", "Alice"]);
  });

  it("export ordering is codepoint-deterministic regardless of DB collation", async () => {
    const db = getDb();
    const s = await setup(db);
    const lower = await seedEntity(db, s, "lower", "Person");
    const upper = await seedEntity(db, s, "upper", "Person");
    await sql`update entities set public_id = 'aaaaaaaaaaaa' where id = ${lower.id}`.execute(db);
    await sql`update entities set public_id = 'BBBBBBBBBBBB' where id = ${upper.id}`.execute(db);
    const document = await s.exports.document(s.ctx, s.f.graphPublicId);
    // 'B' (0x42) precedes 'a' (0x61) in codepoint order; en-US ICU and most
    // DB collations would put 'aaaaaaaaaaaa' first.
    expect(document.entities.map((item) => item.public_id)).toEqual(["BBBBBBBBBBBB", "aaaaaaaaaaaa"]);
  });
});
