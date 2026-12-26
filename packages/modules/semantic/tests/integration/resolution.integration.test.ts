import { sql } from "kysely";
import { expect, it } from "vitest";
import { PostgresOutboxWriter, type Db } from "@corekg/framework";
import { EntityOperationService } from "../../src/application/entity-operation-service.js";
import { EntityService } from "../../src/application/entity-service.js";
import { OntologyResolver } from "../../src/application/ontology-resolver.js";
import { OntologyService } from "../../src/application/ontology-service.js";
import { ResolutionService } from "../../src/application/resolution-service.js";
import { createId } from "@corekg/framework";
import { PostgresEntityOperationTransactions } from "../../src/infrastructure/postgres-entity-operation.repository.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../../src/infrastructure/postgres-entity.repository.js";
import { PostgresGraphRepository } from "../../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../../src/infrastructure/postgres-ontology-resolver.js";
import {
  PostgresResolutionRepository,
  PostgresResolutionTransactions,
} from "../../src/infrastructure/postgres-resolution.repository.js";
import { createBoundGraph, type NamespaceFixture } from "../support/fixtures.js";
import { dbAuthority } from "../support/acl.js";
import { describeDb, useTestDb } from "../support/db.js";

function setup(db: Db) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entities = new EntityService(new PostgresEntityRepository(db), ontology, dbAuthority(db), new PostgresEntityTransactions(db));
  const resolutions = new ResolutionService(
    new PostgresResolutionRepository(db),
    new PostgresResolutionTransactions(db),
    new EntityOperationService(new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter()), ontology),
  );
  return { entities, resolutions };
}

async function candidate(
  db: Db,
  f: NamespaceFixture,
  entityA: number,
  entityB: number,
): Promise<string> {
  const publicId = createId();
  await sql`
    insert into resolution_candidates (
      public_id, org_id, namespace_id, entity_a, entity_b, score, method
    )
    values (${publicId}, ${f.orgId}, ${f.namespaceId}, ${entityA}, ${entityB}, 0.800, 'manual')
  `.execute(db);
  return publicId;
}

async function mergedInto(db: Db, entityId: number): Promise<number | null> {
  const row = await sql<{ merged_into: string | null }>`
    select merged_into from entities where id = ${entityId}
  `.execute(db);
  return row.rows[0]!.merged_into === null ? null : Number(row.rows[0]!.merged_into);
}

describeDb("resolution", () => {
  const getDb = useTestDb();

  it("generates one candidate per pair and deduplicates regeneration", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const keep = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const absorbed = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice duplicate", properties: { name: "Alice duplicate" }, createdBy: f.userId });
    await sql`
      update entities
      set merged_into = ${keep.id}, status = 'merged', normalized_name = 'alice'
      where id = ${absorbed.id}
    `.execute(db);

    await expect(resolutions.generate({ orgId: f.orgId, namespaceId: f.namespaceId })).resolves.toBe(1);
    await expect(resolutions.generate({ orgId: f.orgId, namespaceId: f.namespaceId })).resolves.toBe(0);
    const items = await resolutions.candidates({ orgId: f.orgId, namespaceId: f.namespaceId });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ entityA: keep.publicId, entityB: absorbed.publicId, method: "exact_name" });
  });

  it("merges into the older entity and keeps the old id resolvable", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const first = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const second = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });
    const candidateId = await candidate(db, f, first.id, second.id);

    await resolutions.merge({
      orgId: f.orgId,
      candidatePublicId: candidateId,
      actorId: f.userId,
      reason: "same person",
    });

    await expect(entities.resolve(second.id)).resolves.toBe(first.id);
    await expect(entities.get(f.orgId, second.publicId)).resolves.toMatchObject({ id: first.id });
    const audit = await sql<{ count: number }>`
      select count(*)::int as count from entity_merges where merged_id = ${second.id}
    `.execute(db);
    expect(audit.rows[0]!.count).toBe(1);
  });

  it("rolls back the entity update when the merge audit cannot be written", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const canonical = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const merged = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });
    const candidateId = await candidate(db, f, canonical.id, merged.id);
    await sql`
      insert into entity_merges (
        public_id, org_id, namespace_id, canonical_id, merged_id, merged_by, reason
      )
      values (${createId()}, ${f.orgId}, ${f.namespaceId}, ${canonical.id}, ${merged.id}, ${f.userId}, 'pre-existing')
    `.execute(db);

    await expect(
      resolutions.merge({
        orgId: f.orgId,
        candidatePublicId: candidateId,
        actorId: f.userId,
        reason: "should fail",
      }),
    ).rejects.toThrow();

    await expect(mergedInto(db, merged.id)).resolves.toBeNull();
  });

  it("rejects a merge that would create a cycle", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const first = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const second = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });
    await sql`update entities set merged_into = ${second.id}, status = 'merged' where id = ${first.id}`.execute(db);
    await sql`update entities set merged_into = ${first.id}, status = 'merged' where id = ${second.id}`.execute(db);
    const candidateId = await candidate(db, f, first.id, second.id);

    await expect(
      resolutions.merge({
        orgId: f.orgId,
        candidatePublicId: candidateId,
        actorId: f.userId,
        reason: "cycle",
      }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("keeps a rejected candidate out of the queue", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const first = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const second = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });
    const candidateId = await candidate(db, f, first.id, second.id);

    await resolutions.reject({
      orgId: f.orgId,
      candidatePublicId: candidateId,
      actorId: f.userId,
      reason: "different people",
    });

    await expect(resolutions.candidates({ orgId: f.orgId, namespaceId: f.namespaceId })).resolves.toEqual([]);
    await expect(
      resolutions.merge({
        orgId: f.orgId,
        candidatePublicId: candidateId,
        actorId: f.userId,
        reason: "too late",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("splits by restoring a merged entity and creating a new one", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const source = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const absorbed = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice Smith", properties: { name: "Alice Smith" }, createdBy: f.userId });
    await sql`update entities set merged_into = ${source.id}, status = 'merged' where id = ${absorbed.id}`.execute(db);

    await resolutions.split({
      orgId: f.orgId,
      sourcePublicId: source.publicId,
      names: ["Alice Smith", "Alicia"],
      actorId: f.userId,
      reason: "not the same person",
    });

    await expect(mergedInto(db, absorbed.id)).resolves.toBeNull();
    const created = await sql<{ count: number }>`
      select count(*)::int as count from entities
      where namespace_id = ${f.namespaceId} and normalized_name = 'alicia'
    `.execute(db);
    expect(created.rows[0]!.count).toBe(1);

    const audit = await sql<{ split_ids: string[] }>`
      select split_ids from entity_splits where source_entity_id = ${source.id}
    `.execute(db);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.split_ids).toHaveLength(2);
  });
});
