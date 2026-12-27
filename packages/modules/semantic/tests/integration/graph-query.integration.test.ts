import { sql } from "kysely";
import { expect, it } from "vitest";
import type { Db } from "@corekg/framework";
import { createPostgresReadFilter } from "@corekg/permission";
import { EntityService } from "../../src/application/entity-service.js";
import { OntologyResolver } from "../../src/application/ontology-resolver.js";
import { OntologyService } from "../../src/application/ontology-service.js";
import { RelationService } from "../../src/application/relation-service.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../../src/infrastructure/postgres-entity.repository.js";
import { PostgresGraphQueryRepository } from "../../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "../../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../../src/infrastructure/postgres-relation.repository.js";
import { createBoundGraph, createNamespace, type NamespaceFixture } from "../support/fixtures.js";
import { dbAuthority } from "../support/acl.js";
import { describeDb, useTestDb } from "../support/db.js";

function ontologyService(db: Db): OntologyService {
  return new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
}

/** Repo-level reads take the real SQL filter plus the fixture's caller. */
const readAcl = (f: NamespaceFixture) => ({
  readFilter: createPostgresReadFilter(),
  caller: { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0 },
});

async function publish(db: Db, table: "entities" | "relations", ids: number[]): Promise<void> {
  await sql`update ${sql.table(table)} set status = 'published' where id = any(${ids}::bigint[])`.execute(
    db,
  );
}

async function seedChain(db: Db) {
  const f = await createBoundGraph(db);
  const ontology = ontologyService(db);
  const entities = new EntityService(new PostgresEntityRepository(db), ontology, dbAuthority(db), new PostgresEntityTransactions(db));
  const relations = new RelationService(
    new PostgresRelationRepository(db),
    new PostgresEntityRepository(db),
    ontology,
    dbAuthority(db),
    new PostgresRelationTransactions(db),
  );
  const alice = await entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Person",
    name: "Alice",
    properties: { name: "Alice" },
    createdBy: f.userId,
  });
  const acme = await entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Organization",
    name: "Acme",
    properties: { name: "Acme" },
    createdBy: f.userId,
  });
  const widget = await entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Product",
    name: "Widget",
    properties: { name: "Widget" },
    createdBy: f.userId,
  });
  const worked = await relations.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    subjectId: alice.id,
    relationType: "EMPLOYED_BY",
    objectId: acme.id,
    validFrom: new Date("2026-01-01T00:00:00Z"),
    validTo: new Date("2026-02-01T00:00:00Z"),
    createdBy: f.userId,
  });
  const owns = await relations.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    subjectId: acme.id,
    relationType: "OWNS",
    objectId: widget.id,
    validFrom: new Date("2026-01-01T00:00:00Z"),
    createdBy: f.userId,
  });
  await publish(db, "entities", [alice.id, acme.id, widget.id]);
  await publish(db, "relations", [worked.id, owns.id]);
  return { f, alice, acme, widget, ontology };
}

describeDb("graph query", () => {
  const getDb = useTestDb();

  it("walks two hops and stops at the requested depth", async () => {
    const db = getDb();
    const { f, alice, acme, widget } = await seedChain(db);
    const query = new PostgresGraphQueryRepository(db);

    const one = await query.neighbors({
      ...readAcl(f),
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      nodeId: alice.id,
      depth: 1,
      direction: "both",
      edgeTypeId: null,
      asOf: null,
      limit: 200,
    });
    expect(new Set(one.nodes.map((node) => node.publicId))).toEqual(
      new Set([alice.publicId, acme.publicId]),
    );

    const two = await query.neighbors({
      ...readAcl(f),
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      nodeId: alice.id,
      depth: 2,
      direction: "out",
      edgeTypeId: null,
      asOf: null,
      limit: 200,
    });
    expect(new Set(two.nodes.map((node) => node.publicId))).toEqual(
      new Set([alice.publicId, acme.publicId, widget.publicId]),
    );
  });

  it("drops edges outside the as_of window", async () => {
    const db = getDb();
    const { f, alice, widget } = await seedChain(db);
    const query = new PostgresGraphQueryRepository(db);

    const at = new Date("2026-02-15T00:00:00Z");
    const subgraph = await query.neighbors({
      ...readAcl(f),
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      nodeId: alice.id,
      depth: 2,
      direction: "out",
      edgeTypeId: null,
      asOf: at,
      limit: 200,
    });
    expect(subgraph.nodes.map((node) => node.publicId)).not.toContain(widget.publicId);
    expect(subgraph.edges).toHaveLength(0);
  });

  it("filters the node list by tag and never returns another namespace", async () => {
    const db = getDb();
    const { f, alice, ontology } = await seedChain(db);
    const other = await createNamespace(db);
    const query = new PostgresGraphQueryRepository(db);
    const personId = (await ontology.resolveClass(f.namespaceId, { name: "Person" }))!.classId;

    const filtered = await query.listNodes({
      ...readAcl(f),
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      q: undefined,
      tagIds: [personId],
      asOf: undefined,
      cursor: undefined,
      limit: 50,
    });
    expect(filtered.items.map((node) => node.publicId)).toEqual([alice.publicId]);

    const elsewhere = await query.listNodes({
      ...readAcl(other),
      orgId: other.orgId,
      namespaceId: other.namespaceId,
      q: undefined,
      tagIds: [personId],
      asOf: undefined,
      cursor: undefined,
      limit: 50,
    });
    expect(elsewhere.items).toHaveLength(0);
  });

  it("isolates traversal and relation lists when two namespaces share an org", async () => {
    const db = getDb();
    const { f, alice, acme } = await seedChain(db);
    const second = await createBoundGraph(db, { orgId: f.orgId });
    const ontology = ontologyService(db);
    const entities = new EntityService(new PostgresEntityRepository(db), ontology, dbAuthority(db), new PostgresEntityTransactions(db));
    const relations = new RelationService(
      new PostgresRelationRepository(db),
      new PostgresEntityRepository(db),
      ontology,
      dbAuthority(db),
      new PostgresRelationTransactions(db),
    );
    const otherAlice = await entities.create({
      orgId: f.orgId,
      namespaceId: second.namespaceId,
      class: "Person",
      name: "Alice",
      properties: { name: "Alice" },
      createdBy: f.userId,
    });
    const otherAcme = await entities.create({
      orgId: f.orgId,
      namespaceId: second.namespaceId,
      class: "Organization",
      name: "Acme",
      properties: { name: "Acme" },
      createdBy: f.userId,
    });
    const otherRelation = await relations.create({
      orgId: f.orgId,
      namespaceId: second.namespaceId,
      subjectId: otherAlice.id,
      relationType: "EMPLOYED_BY",
      objectId: otherAcme.id,
      createdBy: f.userId,
    });
    await publish(db, "entities", [otherAlice.id, otherAcme.id]);
    await publish(db, "relations", [otherRelation.id]);

    const query = new PostgresGraphQueryRepository(db);
    const traversal = await query.neighbors({
      ...readAcl(f),
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      nodeId: alice.id,
      depth: 2,
      direction: "both",
      edgeTypeId: null,
      asOf: null,
      limit: 200,
    });
    expect(traversal.nodes.map((node) => node.publicId)).not.toContain(otherAlice.publicId);
    expect(traversal.nodes.map((node) => node.publicId)).not.toContain(otherAcme.publicId);
    expect(traversal.nodes.map((node) => node.publicId)).toContain(acme.publicId);

    const secondTraversal = await query.neighbors({
      ...readAcl({ ...f, namespaceId: second.namespaceId }),
      orgId: f.orgId,
      namespaceId: second.namespaceId,
      nodeId: otherAlice.id,
      depth: 1,
      direction: "both",
      edgeTypeId: null,
      asOf: null,
      limit: 200,
    });
    expect(secondTraversal.nodes.map((node) => node.publicId)).not.toContain(alice.publicId);

    const list = await query.listRelations({
      ...readAcl({ ...f, namespaceId: second.namespaceId }),
      orgId: f.orgId,
      namespaceId: second.namespaceId,
      q: undefined,
      subject: undefined,
      object: undefined,
      typeId: undefined,
      cursor: undefined,
      limit: 50,
    });
    expect(list.items.map((relation) => relation.publicId)).toEqual([otherRelation.publicId]);
  });
});
