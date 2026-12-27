import { sql } from "kysely";
import { expect, it } from "vitest";
import { AppError, PostgresOutboxWriter, type Db } from "@corekg/framework";
import type { AuthenticatedCaller, Id } from "@corekg/shared";
import { EntityService } from "../src/application/entity-service.js";
import { EventService } from "../src/application/event-service.js";
import { FactService } from "../src/application/fact-service.js";
import { GraphQueryService } from "../src/application/graph-query-service.js";
import { RelationService } from "../src/application/relation-service.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresKnowledgeTransactions } from "../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../src/infrastructure/postgres-relation.repository.js";
import { createNamespace, type NamespaceFixture } from "./support/fixtures.js";
import { bindReadRole, dbAuthority, grantAcl } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { randomUUID } from "node:crypto";

const shortId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

interface Seed {
  id: Id;
  publicId: string;
}

async function seedEntity(
  db: Db,
  f: NamespaceFixture,
  name: string,
  opts: { visibility?: "space" | "restricted"; className?: string } = {},
): Promise<Seed> {
  const cls = await sql<{ id: string }>`
    select id from ontology_classes where name = ${opts.className ?? "Person"} limit 1
  `.execute(db);
  const row = await sql<Seed & { id: string }>`
    insert into entities
      (public_id, org_id, namespace_id, class_id, canonical_name, normalized_name, visibility, status, created_by)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${Number(cls.rows[0]!.id)}, ${name}, ${name.toLowerCase()},
       ${opts.visibility ?? "space"}, 'published', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId: row.rows[0]!.publicId };
}

async function seedRelation(
  db: Db,
  f: NamespaceFixture,
  subject: Seed,
  object: Seed,
  opts: { visibility?: "space" | "restricted" } = {},
): Promise<Seed> {
  const type = await sql<{ id: string }>`
    select id from ontology_relations where name = 'RELATED_TO' limit 1
  `.execute(db);
  const row = await sql<{ id: string; publicId: string }>`
    insert into relations
      (public_id, org_id, namespace_id, subject_id, relation_type_id, object_id, visibility, status, created_by)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${subject.id}, ${Number(type.rows[0]!.id)}, ${object.id},
       ${opts.visibility ?? "space"}, 'published', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId: row.rows[0]!.publicId };
}

async function seedFact(
  db: Db,
  f: NamespaceFixture,
  subject: Seed,
  predicate: string,
  opts: { visibility?: "space" | "restricted"; value?: string } = {},
): Promise<Seed> {
  const row = await sql<{ id: string; publicId: string }>`
    insert into facts
      (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, visibility, status, created_by)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${subject.id}, ${predicate}, 'string', ${opts.value ?? "v"},
       ${opts.visibility ?? "space"}, 'published', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  const id = Number(row.rows[0]!.id);
  await sql`
    insert into fact_values (fact_id, value_type, text_value) values (${id}, 'string', ${opts.value ?? "v"})
  `.execute(db);
  return { id, publicId: row.rows[0]!.publicId };
}

async function seedEvent(
  db: Db,
  f: NamespaceFixture,
  subject: Seed,
  opts: { visibility?: "space" | "restricted" } = {},
): Promise<Seed> {
  const row = await sql<{ id: string; publicId: string }>`
    insert into events
      (public_id, org_id, namespace_id, event_type, subject_id, occurred_at, visibility, status, created_by)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId}, 'signed', ${subject.id}, now(),
       ${opts.visibility ?? "space"}, 'published', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId: row.rows[0]!.publicId };
}

interface EvidenceSeed {
  evidence: Seed;
  documentId: Id;
  passageId: Id;
  documentPublicId: string;
  passagePublicId: string;
}

async function seedEvidence(
  db: Db,
  f: NamespaceFixture,
  target: Seed,
  opts: { anchor?: "document" | "passage" | "none"; content?: string } = {},
): Promise<EvidenceSeed> {
  const anchor = opts.anchor ?? "passage";
  const doc = await sql<{ id: string; publicId: string }>`
    insert into documents (public_id, org_id, namespace_id, title, status, created_by)
    values (${shortId()}, ${f.orgId}, ${f.namespaceId}, 'doc', 'active', ${f.userId})
    returning id, public_id as "publicId"
  `.execute(db);
  const documentId = Number(doc.rows[0]!.id);
  const version = await sql<{ id: string }>`
    insert into document_versions
      (public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri)
    values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${documentId}, 1, ${shortId()}, 's3://test')
    returning id
  `.execute(db);
  const versionId = Number(version.rows[0]!.id);
  const passage = await sql<{ id: string; publicId: string }>`
    insert into passages
      (public_id, org_id, namespace_id, document_id, document_version_id, section_no, content, status)
    values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${documentId}, ${versionId}, 1, 'passage text', 'active')
    returning id, public_id as "publicId"
  `.execute(db);
  const passageId = Number(passage.rows[0]!.id);
  const evidence = await sql<{ id: string; publicId: string }>`
    insert into evidences
      (public_id, org_id, namespace_id, document_id, document_version_id, passage_id, block_id,
       evidence_type, content, content_hash, status)
    values
      (${shortId()}, ${f.orgId}, ${f.namespaceId},
       ${anchor === "none" ? null : documentId}, ${anchor === "none" ? null : versionId},
       ${anchor === "passage" ? passageId : null}, ${shortId()},
       'document_passage', ${opts.content ?? "evidence summary"}, ${shortId()}, 'active')
    returning id, public_id as "publicId"
  `.execute(db);
  const evidenceId = Number(evidence.rows[0]!.id);
  await sql`
    insert into evidence_links (evidence_id, target_type, target_id, relation)
    values (${evidenceId}, 'entity', ${target.id}, 'supports')
  `.execute(db);
  return {
    evidence: { id: evidenceId, publicId: evidence.rows[0]!.publicId },
    documentId,
    passageId,
    documentPublicId: doc.rows[0]!.publicId,
    passagePublicId: passage.rows[0]!.publicId,
  };
}

const callerOf = (f: NamespaceFixture): AuthenticatedCaller => ({
  orgId: f.orgId,
  userId: f.userId,
  uinId: 0,
  employeeId: 0,
});

async function setup(db: Db, opts: { evidenceGrant?: boolean } = {}) {
  const f = await createNamespace(db);
  await bindReadRole(db, {
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    userId: f.userId,
    resourceTypes: [
      "space", "document", "passage",
      ...(opts.evidenceGrant === false ? [] : ["evidence"] as const),
    ],
  });
  const authority = dbAuthority(db);
  const ctx = await authority.issue({
    caller: callerOf(f),
    namespaceId: f.namespaceId,
    resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
  });
  const graphs = new PostgresGraphRepository(db);
  const queryRepository = new PostgresGraphQueryRepository(db);
  const query = new GraphQueryService(graphs, queryRepository, authority);
  const entityRepository = new PostgresEntityRepository(db);
  const entities = new EntityService(entityRepository, {} as never, authority, new PostgresEntityTransactions(db));
  const relations = new RelationService(
    new PostgresRelationRepository(db),
    entityRepository,
    {} as never,
    authority,
    new PostgresRelationTransactions(db),
  );
  const knowledgeTransactions = new PostgresKnowledgeTransactions(db, new PostgresOutboxWriter());
  const facts = new FactService(
    new PostgresFactRepository(db),
    entityRepository,
    {} as never,
    authority,
    knowledgeTransactions,
    queryRepository,
  );
  const events = new EventService(
    new PostgresEventRepository(db),
    entityRepository,
    {} as never,
    authority,
    knowledgeTransactions,
    queryRepository,
  );
  // knowledge_graphs.ontology_id is unique; give every fixture its own ontology.
  const ontology = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version)
    values (${shortId()}, 'customer', ${f.orgId}, ${shortId()}, 1)
    returning id
  `.execute(db);
  const graph = await sql<{ publicId: string }>`
    insert into knowledge_graphs
      (public_id, org_id, namespace_id, ontology_id, name, description, status, created_by)
    values (${shortId()}, ${f.orgId}, ${f.namespaceId}, ${Number(ontology.rows[0]!.id)}, 'g', '', 'active', ${f.userId})
    returning public_id as "publicId"
  `.execute(db);
  return { f, ctx, authority, query, entities, relations, facts, events, graphPublicId: graph.rows[0]!.publicId };
}

const publicIds = (items: Array<{ publicId: string }>): string[] => items.map((item) => item.publicId);

describeDb("P0 indirect leak: graph reads never expose invisible objects", () => {
  const getDb = useTestDb();

  it("hides restricted and denied nodes from lists, detail and traversal", async () => {
    const s = await setup(getDb());
    const visible = await seedEntity(getDb(), s.f, "Visible");
    const restricted = await seedEntity(getDb(), s.f, "Restricted", { visibility: "restricted" });
    const denied = await seedEntity(getDb(), s.f, "Denied");
    await grantAcl(getDb(), {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "entity",
      resourceId: denied.id, userId: s.f.userId, effect: "deny",
    });
    await seedRelation(getDb(), s.f, visible, restricted);
    await seedRelation(getDb(), s.f, visible, denied);

    const list = await s.query.listNodes(s.ctx, s.graphPublicId, {
      q: undefined, tagIds: undefined, asOf: undefined, cursor: undefined, limit: 50,
    });
    expect(publicIds(list.items)).toEqual([visible.publicId]);

    await expect(s.query.node(s.ctx, s.graphPublicId, restricted.publicId))
      .rejects.toMatchObject({ status: 404 });
    await expect(s.query.node(s.ctx, s.graphPublicId, denied.publicId))
      .rejects.toMatchObject({ status: 404 });

    const subgraph = await s.query.neighbors(s.ctx, s.graphPublicId, visible.publicId, {
      depth: 2, direction: "both", edgeTypeId: null, asOf: null, limit: 200,
    });
    expect(publicIds(subgraph.nodes)).toEqual([visible.publicId]);
    expect(subgraph.edges).toHaveLength(0);

    const detail = await s.query.node(s.ctx, s.graphPublicId, visible.publicId);
    expect(detail.outgoing).toHaveLength(0);
    expect(detail.incoming).toHaveLength(0);
  });

  it("hides restricted relations and relations with invisible endpoints", async () => {
    const s = await setup(getDb());
    const a = await seedEntity(getDb(), s.f, "A");
    const b = await seedEntity(getDb(), s.f, "B");
    const hidden = await seedEntity(getDb(), s.f, "Hidden", { visibility: "restricted" });
    const open = await seedRelation(getDb(), s.f, a, b);
    const restricted = await seedRelation(getDb(), s.f, a, b, { visibility: "restricted" });
    const leaky = await seedRelation(getDb(), s.f, a, hidden);

    const list = await s.query.listRelations(s.ctx, s.graphPublicId, {
      subject: undefined, object: undefined, typeId: undefined, q: undefined, cursor: undefined, limit: 50,
    });
    expect(publicIds(list.items)).toEqual([open.publicId]);
    expect(publicIds(list.items)).not.toContain(restricted.publicId);
    expect(publicIds(list.items)).not.toContain(leaky.publicId);

    const detail = await s.query.node(s.ctx, s.graphPublicId, a.publicId);
    expect(publicIds(detail.outgoing)).toEqual([open.publicId]);

    const subgraph = await s.query.neighbors(s.ctx, s.graphPublicId, a.publicId, {
      depth: 1, direction: "both", edgeTypeId: null, asOf: null, limit: 200,
    });
    expect(publicIds(subgraph.edges)).toEqual([open.publicId]);
    expect(publicIds(subgraph.nodes)).not.toContain(hidden.publicId);
  });

  it("does not traverse through invisible intermediate nodes", async () => {
    const s = await setup(getDb());
    const a = await seedEntity(getDb(), s.f, "A");
    const b = await seedEntity(getDb(), s.f, "B", { visibility: "restricted" });
    const c = await seedEntity(getDb(), s.f, "C");
    await seedRelation(getDb(), s.f, a, b);
    await seedRelation(getDb(), s.f, b, c);

    const viaB = await s.query.neighbors(s.ctx, s.graphPublicId, a.publicId, {
      depth: 2, direction: "both", edgeTypeId: null, asOf: null, limit: 200,
    });
    expect(publicIds(viaB.nodes)).toEqual([a.publicId]);

    await seedRelation(getDb(), s.f, a, c);
    const direct = await s.query.neighbors(s.ctx, s.graphPublicId, a.publicId, {
      depth: 2, direction: "both", edgeTypeId: null, asOf: null, limit: 200,
    });
    expect(publicIds(direct.nodes).sort()).toEqual([a.publicId, c.publicId].sort());
  });

  it("counts only visible nodes against the traversal limit", async () => {
    const s = await setup(getDb());
    const hub = await seedEntity(getDb(), s.f, "Hub");
    const invisible: Seed[] = [];
    for (let i = 0; i < 5; i += 1) {
      const node = await seedEntity(getDb(), s.f, `Hidden${i}`, { visibility: "restricted" });
      invisible.push(node);
      await seedRelation(getDb(), s.f, hub, node);
    }
    const ok = await s.query.neighbors(s.ctx, s.graphPublicId, hub.publicId, {
      depth: 1, direction: "both", edgeTypeId: null, asOf: null, limit: 1,
    });
    expect(publicIds(ok.nodes)).toEqual([hub.publicId]);

    const visiblePeer = await seedEntity(getDb(), s.f, "Peer");
    await seedRelation(getDb(), s.f, hub, visiblePeer);
    await expect(
      s.query.neighbors(s.ctx, s.graphPublicId, hub.publicId, {
        depth: 1, direction: "both", edgeTypeId: null, asOf: null, limit: 1,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("filters search hits before truncation and cursor counts", async () => {
    const s = await setup(getDb());
    const visible1 = await seedEntity(getDb(), s.f, "Policy Alpha");
    const visible2 = await seedEntity(getDb(), s.f, "Policy Beta");
    for (let i = 0; i < 3; i += 1) {
      await seedEntity(getDb(), s.f, `Policy Hidden${i}`, { visibility: "restricted" });
    }
    const page = await s.query.listNodes(s.ctx, s.graphPublicId, {
      q: "Policy", tagIds: undefined, asOf: undefined, cursor: undefined, limit: 2,
    });
    expect(publicIds(page.items).sort()).toEqual([visible1.publicId, visible2.publicId].sort());
    expect(page.nextCursor).toBeNull();
  });

  it("terminates on cyclic relations", async () => {
    const s = await setup(getDb());
    const a = await seedEntity(getDb(), s.f, "A");
    const b = await seedEntity(getDb(), s.f, "B");
    await seedRelation(getDb(), s.f, a, b);
    await seedRelation(getDb(), s.f, b, a);
    const subgraph = await s.query.neighbors(s.ctx, s.graphPublicId, a.publicId, {
      depth: 3, direction: "both", edgeTypeId: null, asOf: null, limit: 200,
    });
    expect(publicIds(subgraph.nodes).sort()).toEqual([a.publicId, b.publicId].sort());
    expect(subgraph.edges).toHaveLength(2);
  });

  it("lets an explicit allow or a relation role grant expose restricted rows", async () => {
    const db = getDb();
    const s = await setup(db);
    const a = await seedEntity(db, s.f, "A");
    const b = await seedEntity(db, s.f, "B");
    const restrictedEntity = await seedEntity(db, s.f, "Secret", { visibility: "restricted" });
    const restrictedRelation = await seedRelation(db, s.f, a, b, { visibility: "restricted" });
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "entity",
      resourceId: restrictedEntity.id, userId: s.f.userId, effect: "allow",
    });
    await bindReadRole(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, userId: s.f.userId,
      resourceTypes: ["relation"],
    });

    const list = await s.query.listNodes(s.ctx, s.graphPublicId, {
      q: undefined, tagIds: undefined, asOf: undefined, cursor: undefined, limit: 50,
    });
    expect(publicIds(list.items)).toContain(restrictedEntity.publicId);
    const relations = await s.query.listRelations(s.ctx, s.graphPublicId, {
      subject: undefined, object: undefined, typeId: undefined, q: undefined, cursor: undefined, limit: 50,
    });
    expect(publicIds(relations.items)).toContain(restrictedRelation.publicId);
  });

  it("filters facts by fact ACL and subject readability, including conflicts", async () => {
    const db = getDb();
    const s = await setup(db);
    const subject = await seedEntity(db, s.f, "Subject");
    const hiddenSubject = await seedEntity(db, s.f, "HiddenSubject", { visibility: "restricted" });
    const openFact = await seedFact(db, s.f, subject, "p1");
    const restrictedFact = await seedFact(db, s.f, subject, "p2", { visibility: "restricted" });
    const deniedFact = await seedFact(db, s.f, subject, "p3");
    const hiddenSubjectFact = await seedFact(db, s.f, hiddenSubject, "p4");
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "fact",
      resourceId: deniedFact.id, userId: s.f.userId, effect: "deny",
    });
    const conflictingA = await seedFact(db, s.f, subject, "p5", { value: "x" });
    const conflictingB = await seedFact(db, s.f, subject, "p5", { value: "y", visibility: "restricted" });

    const page = await s.facts.list(s.ctx, {});
    const ids = publicIds(page.items);
    expect(ids).toContain(openFact.publicId);
    expect(ids).not.toContain(restrictedFact.publicId);
    expect(ids).not.toContain(deniedFact.publicId);
    expect(ids).not.toContain(hiddenSubjectFact.publicId);

    const conflicts = await s.facts.conflicts(s.ctx, {});
    expect(conflicts).toHaveLength(0);
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "fact",
      resourceId: conflictingB.id, userId: s.f.userId, effect: "allow",
    });
    const allowedConflicts = await s.facts.conflicts(s.ctx, {});
    expect(allowedConflicts).toHaveLength(1);
    expect(allowedConflicts[0]!.existing.publicId).toBe(conflictingA.publicId);
    expect(allowedConflicts[0]!.conflicting.publicId).toBe(conflictingB.publicId);
  });

  it("filters events by visibility and subject readability", async () => {
    const db = getDb();
    const s = await setup(db);
    const subject = await seedEntity(db, s.f, "Subject");
    const hiddenSubject = await seedEntity(db, s.f, "HiddenSubject", { visibility: "restricted" });
    const openEvent = await seedEvent(db, s.f, subject);
    const restrictedEvent = await seedEvent(db, s.f, subject, { visibility: "restricted" });
    const hiddenSubjectEvent = await seedEvent(db, s.f, hiddenSubject);

    const page = await s.events.list(s.ctx, {});
    const ids = publicIds(page.items);
    expect(ids).toEqual([openEvent.publicId]);
    expect(ids).not.toContain(restrictedEvent.publicId);
    expect(ids).not.toContain(hiddenSubjectEvent.publicId);
  });

  it("checks document, passage and evidence anchors independently of entity readability", async () => {
    const db = getDb();
    const s = await setup(db);
    const entity = await seedEntity(db, s.f, "Entity");
    const ok = await seedEvidence(db, s.f, entity, { content: "ok summary" });
    const docDenied = await seedEvidence(db, s.f, entity, { content: "doc denied summary" });
    const passageDenied = await seedEvidence(db, s.f, entity, { content: "passage denied summary" });
    const deletedDoc = await seedEvidence(db, s.f, entity, { content: "deleted doc summary" });
    const anchorless = await seedEvidence(db, s.f, entity, { anchor: "none", content: "anchorless summary" });
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "document",
      resourceId: docDenied.documentId, userId: s.f.userId, effect: "deny",
    });
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "passage",
      resourceId: passageDenied.passageId, userId: s.f.userId, effect: "deny",
    });
    await sql`update documents set status = 'deleted', deleted_at = now() where id = ${deletedDoc.documentId}`.execute(db);

    const detail = await s.query.node(s.ctx, s.graphPublicId, entity.publicId);
    const contents = detail.evidence.map((item) => item.content);
    expect(contents).toEqual(["ok summary"]);
    expect(detail.evidence[0]!.publicId).toBe(ok.evidence.publicId);
    // Evidence ids on the wire are public ids, never internal bigints.
    expect(detail.evidence[0]!.documentPublicId).toBe(ok.documentPublicId);
    expect(detail.evidence[0]!.passagePublicId).toBe(ok.passagePublicId);
    expect(detail.evidence[0]!.targetPublicId).toBe(entity.publicId);
    expect(contents).not.toContain("doc denied summary");
    expect(contents).not.toContain("anchorless summary");
    expect(publicIds(detail.evidence)).not.toContain(anchorless.evidence.publicId);
  });

  it("hides an evidence row that is explicitly denied even when its anchors are readable", async () => {
    const db = getDb();
    const s = await setup(db);
    const entity = await seedEntity(db, s.f, "Entity");
    const ok = await seedEvidence(db, s.f, entity, { content: "ok summary" });
    const denied = await seedEvidence(db, s.f, entity, { content: "denied evidence summary" });
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "evidence",
      resourceId: denied.evidence.id, userId: s.f.userId, effect: "deny",
    });

    const detail = await s.query.node(s.ctx, s.graphPublicId, entity.publicId);
    expect(detail.evidence.map((item) => item.content)).toEqual(["ok summary"]);
    expect(detail.evidence[0]!.publicId).toBe(ok.evidence.publicId);
  });

  it("hides evidence without an evidence grant even when document and passage are readable", async () => {
    const db = getDb();
    const s = await setup(db, { evidenceGrant: false });
    const entity = await seedEntity(db, s.f, "Entity");
    await seedEvidence(db, s.f, entity, { content: "ungranted summary" });

    const detail = await s.query.node(s.ctx, s.graphPublicId, entity.publicId);
    expect(detail.evidence).toEqual([]);
  });

  it("keeps evidence hidden when the entity is readable but its document is denied", async () => {
    const db = getDb();
    const s = await setup(db);
    const restricted = await seedEntity(db, s.f, "Restricted", { visibility: "restricted" });
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "entity",
      resourceId: restricted.id, userId: s.f.userId, effect: "allow",
    });
    const seeded = await seedEvidence(db, s.f, restricted, { content: "secret summary" });
    await grantAcl(db, {
      orgId: s.f.orgId, namespaceId: s.f.namespaceId, resourceType: "document",
      resourceId: seeded.documentId, userId: s.f.userId, effect: "deny",
    });
    const detail = await s.query.node(s.ctx, s.graphPublicId, restricted.publicId);
    expect(detail.evidence).toHaveLength(0);
  });

  it("entity and relation list surfaces apply the same filter", async () => {
    const db = getDb();
    const s = await setup(db);
    const visible = await seedEntity(db, s.f, "Visible");
    const restricted = await seedEntity(db, s.f, "Restricted", { visibility: "restricted" });
    const relation = await seedRelation(db, s.f, visible, restricted);

    const entities = await s.entities.list(s.ctx, {});
    expect(publicIds(entities.items)).toEqual([visible.publicId]);
    const relations = await s.relations.list(s.ctx, {});
    expect(publicIds(relations.items)).not.toContain(relation.publicId);
    await expect(s.entities.getForRead(s.ctx, restricted.publicId)).rejects.toMatchObject({ status: 404 });
    await expect(s.entities.getForRead(s.ctx, visible.publicId)).resolves.toMatchObject({ id: visible.id });
  });

  it("rejects a forged context even against the real database", async () => {
    const s = await setup(getDb());
    const forged = {
      __brand: "AuthorizedGraphReadContext",
      orgId: s.f.orgId,
      namespaceId: s.f.namespaceId,
      caller: callerOf(s.f),
      resourceTypes: [],
    };
    await expect(
      s.query.listNodes(forged as never, s.graphPublicId, {
        q: undefined, tagIds: undefined, asOf: undefined, cursor: undefined, limit: 50,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });
});
