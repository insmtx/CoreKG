import { sql } from "kysely";
import { expect, it } from "vitest";
import { PostgresOutboxWriter, type Db } from "@corekg/framework";
import { EntityService } from "../../src/application/entity-service.js";
import { FactService } from "../../src/application/fact-service.js";
import { OntologyResolver } from "../../src/application/ontology-resolver.js";
import { OntologyService } from "../../src/application/ontology-service.js";
import { RelationService } from "../../src/application/relation-service.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../../src/infrastructure/postgres-entity.repository.js";
import { PostgresFactRepository } from "../../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "../../src/infrastructure/postgres-graph.repository.js";
import { PostgresKnowledgeTransactions } from "../../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresOntologyRepository } from "../../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../../src/infrastructure/postgres-relation.repository.js";
import { createBoundGraph } from "../support/fixtures.js";
import { spaceReader } from "../support/acl.js";
import type { GraphReadContextAuthority } from "@corekg/permission";
import { describeDb, useTestDb } from "../support/db.js";

function services(db: Db, authority: GraphReadContextAuthority) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entityRepository = new PostgresEntityRepository(db);
  const factRepository = new PostgresFactRepository(db);
  return {
    ontology,
    entities: new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db)),
    relations: new RelationService(new PostgresRelationRepository(db), entityRepository, ontology, authority, new PostgresRelationTransactions(db)),
    facts: new FactService(
      factRepository,
      entityRepository,
      ontology,
      authority,
      new PostgresKnowledgeTransactions(db, new PostgresOutboxWriter()),
      new PostgresGraphQueryRepository(db),
    ),
  };
}

describeDb("semantic repositories", () => {
  const getDb = useTestDb();

  it("deduplicates concurrent creates with the same normalized name", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority } = await spaceReader(db, f);
    const { entities } = services(db, authority);

    const [first, second] = await Promise.all([
      entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId }),
      entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "  ＡLICE ", properties: { name: "  ＡLICE " }, createdBy: f.userId }),
    ]);

    expect(second.publicId).toBe(first.publicId);
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entities where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(count.rows[0]!.count).toBe(1);
  });

  it("returns only published facts and respects the as_of boundary", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities, facts } = services(db, authority);
    const alice = await entities.create({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      class: "Person",
      name: "Alice",
      properties: { name: "Alice" },
      createdBy: f.userId,
    });
    const options = { orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id, predicate: "description", createdBy: f.userId };

    const oldFact = await facts.create({
      ...options,
      value: { type: "string", value: "old" },
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: new Date("2026-02-01T00:00:00Z"),
    });
    const newFact = await facts.create({
      ...options,
      value: { type: "string", value: "new" },
      validFrom: new Date("2026-02-01T00:00:00Z"),
    });
    await publish(db, "facts", [oldFact.id]);

    const beforeBoundary = await facts.list(ctx, {
      subjectId: alice.id,
      asOf: new Date("2026-01-15T00:00:00Z"),
    });
    expect(beforeBoundary.items.map((fact) => fact.publicId)).toEqual([oldFact.publicId]);

    const atBoundary = await facts.list(ctx, {
      subjectId: alice.id,
      asOf: new Date("2026-02-01T00:00:00Z"),
    });
    expect(atBoundary.items).toHaveLength(0);

    await publish(db, "facts", [newFact.id]);
    const afterBoundary = await facts.list(ctx, {
      subjectId: alice.id,
      asOf: new Date("2026-02-01T00:00:00Z"),
    });
    expect(afterBoundary.items.map((fact) => fact.publicId)).toEqual([newFact.publicId]);
  });

  it("detects overlapping facts with different values and ignores adjacent windows", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities, facts } = services(db, authority);
    const alice = await entities.create({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      class: "Person",
      name: "Alice",
      properties: { name: "Alice" },
      createdBy: f.userId,
    });
    const options = { orgId: f.orgId, namespaceId: f.namespaceId, subjectId: alice.id, predicate: "description", createdBy: f.userId };
    const first = await facts.create({
      ...options,
      value: { type: "string", value: "42" },
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: new Date("2026-02-01T00:00:00Z"),
    });
    const conflicting = await facts.create({
      ...options,
      value: { type: "string", value: "43" },
      validFrom: new Date("2026-01-15T00:00:00Z"),
      validTo: null,
    });
    await facts.create({
      ...options,
      value: { type: "string", value: "44" },
      validFrom: new Date("2026-02-01T00:00:00Z"),
    });
    await publish(db, "facts", [first.id, conflicting.id]);

    const found = await facts.conflicts(ctx, {});
    expect(found).toHaveLength(1);
    expect(found[0]?.existing.publicId).toBe(first.publicId);
    expect(found[0]?.conflicting.publicId).toBe(conflicting.publicId);
    expect(found[0]?.overlapFrom.toISOString()).toBe("2026-01-15T00:00:00.000Z");
    expect(found[0]?.overlapTo?.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });

  it("filters relations by as_of and never returns proposed rows", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority, ctx } = await spaceReader(db, f);
    const { entities, relations } = services(db, authority);
    const alice = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const acme = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Organization", name: "Acme", properties: { name: "Acme" }, createdBy: f.userId });

    const relation = await relations.create({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      subjectId: alice.id,
      relationType: "EMPLOYED_BY",
      objectId: acme.id,
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: new Date("2026-02-01T00:00:00Z"),
      createdBy: f.userId,
    });
    expect(relation.relationTypeName).toBe("EMPLOYED_BY");
    expect(relation.subjectPublicId).toBe(alice.publicId);

    const proposed = await relations.list(ctx, { asOf: new Date("2026-01-15T00:00:00Z") });
    expect(proposed.items).toHaveLength(0);

    await publish(db, "relations", [relation.id]);
    const published = await relations.list(ctx, { asOf: new Date("2026-01-15T00:00:00Z") });
    expect(published.items.map((row) => row.publicId)).toEqual([relation.publicId]);

    const expired = await relations.list(ctx, { asOf: new Date("2026-02-01T00:00:00Z") });
    expect(expired.items).toHaveLength(0);
  });
});

async function publish(db: Db, table: "facts" | "relations", ids: number[]): Promise<void> {
  await sql`update ${sql.table(table)} set status = 'published' where id = any(${ids}::bigint[])`.execute(db);
}
