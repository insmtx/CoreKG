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
import { createBoundGraph, type BoundGraphFixture, type NamespaceFixture } from "../support/fixtures.js";
import { seedRelation } from "../support/operation-seeds.js";
import { createResolutionGeneration } from "../../src/infrastructure/resolution-generation.factory.js";
import { createResolutionEnqueuer } from "../../src/application/resolution-enqueuer.js";
import { dbAuthority, fakeAuthority, fakeCtx, grantAcl, spaceReader } from "../support/acl.js";
import { describeDb, useTestDb } from "../support/db.js";

function setup(db: Db) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entities = new EntityService(new PostgresEntityRepository(db), ontology, dbAuthority(db), new PostgresEntityTransactions(db));
  const operations = new EntityOperationService(
    new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter()),
    ontology,
  );
  const authority = fakeAuthority();
  const resolutions = new ResolutionService(
    new PostgresResolutionRepository(db),
    new PostgresResolutionTransactions(db),
    operations,
    authority,
  );
  const generation = createResolutionGeneration(db);
  return { entities, resolutions, generation, operations, authority };
}

/**
 * Two live rows with the same logical class key and normalized name. The
 * partial unique index forbids equal class_id + name among live rows, so the
 * twin points at the platform Person class row instead.
 */
async function liveTwin(
  db: Db,
  entities: EntityService,
  f: BoundGraphFixture,
): Promise<{ keep: { id: number; publicId: string }; twin: { id: number; publicId: string } }> {
  const keep = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
  const twin = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice twin", properties: { name: "Alice twin" }, createdBy: f.userId });
  // A second class row with the same logical key in the graph-local ontology.
  const twinClass = await sql<{ id: string }>`
    insert into ontology_classes (ontology_id, name, class_key)
    values (${f.localOntologyId}, 'Person', 'person') returning id
  `.execute(db);
  await sql`
    update entities
    set normalized_name = 'alice', class_id = ${Number(twinClass.rows[0]!.id)}
    where id = ${twin.id}
  `.execute(db);
  return { keep, twin };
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

  it("generates explainable candidates for live pairs and deduplicates regeneration", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions, generation, authority } = setup(db);
    const { keep, twin } = await liveTwin(db, entities, f);

    await expect(
      generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId }),
    ).resolves.toMatchObject({ created: 1, updated: 0, skipped: 0, queued: false });
    await expect(
      generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId }),
    ).resolves.toMatchObject({ created: 0, updated: 0, skipped: 1 });
    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    const items = await resolutions.candidates(ctx, {});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      entityA: keep.publicId,
      entityB: twin.publicId,
      method: "exact_name",
      score: 1,
      status: "proposed",
      matcherVersion: "v1",
    });
    expect(items[0]!.explanation?.method).toBe("exact_name");
    expect(items[0]!.explanation?.layers[0]?.evidence.join(" ")).toContain("alice");
    expect(items[0]!.matchInputHash).toMatch(/^[0-9a-f]{64}$/);
    // Generation never merges: both rows stay live.
    await expect(mergedInto(db, twin.id)).resolves.toBeNull();
  });

  it("skips upserts when an entity was merged between match and write", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions, generation, authority } = setup(db);
    const { keep, twin } = await liveTwin(db, entities, f);
    await generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId });
    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    const items = await resolutions.candidates(ctx, {});
    const explanation = items[0]!.explanation!;
    // Simulate a merge landing after matching read its snapshots: the write
    // phase must recheck liveness and refuse the stale pair.
    await sql`
      update entities set merged_into = ${keep.id}, status = 'merged' where id = ${twin.id}
    `.execute(db);
    const repo = new PostgresResolutionRepository(db);
    await expect(
      repo.upsertCandidate({
        orgId: f.orgId,
        namespaceId: f.namespaceId,
        entityA: keep.id,
        entityB: twin.id,
        explanation,
        force: true,
      }),
    ).resolves.toBe("skipped");
  });

  it("keeps rejected candidates rejected unless force clears the decision audit", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions, generation, authority } = setup(db);
    await liveTwin(db, entities, f);
    await generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId });
    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    const items = await resolutions.candidates(ctx, {});
    const publicId = items[0]!.publicId;

    await resolutions.reject({
      orgId: f.orgId,
      candidatePublicId: publicId,
      actorId: f.userId,
      reason: "different people",
    });
    const audit = await sql<{ status: string; decided_by: string | null; decided_at: Date | null; reason: string | null }>`
      select status, decided_by, decided_at, reason from resolution_candidates where public_id = ${publicId}
    `.execute(db);
    expect(audit.rows[0]).toMatchObject({ status: "rejected", decided_by: String(f.userId), reason: "different people" });
    expect(audit.rows[0]!.decided_at).not.toBeNull();

    // Without force the rejected row stays untouched.
    await expect(
      generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId }),
    ).resolves.toMatchObject({ created: 0, updated: 0, skipped: 1 });
    // Force revives it as proposed and clears the previous decision.
    await expect(
      generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId, force: true }),
    ).resolves.toMatchObject({ created: 0, updated: 1, skipped: 0 });
    const revived = await sql<{ status: string; decided_by: string | null; decided_at: Date | null; reason: string | null }>`
      select status, decided_by, decided_at, reason from resolution_candidates where public_id = ${publicId}
    `.execute(db);
    expect(revived.rows[0]).toEqual({ status: "proposed", decided_by: null, decided_at: null, reason: null });
  });

  it("entity-scoped property blocking finds the pair when the target is the lower id", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions, generation, authority } = setup(db);
    const a = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice", description: "shared bio" }, createdBy: f.userId });
    const b = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob", properties: { name: "Bob", description: "shared bio" }, createdBy: f.userId });

    await generation.entityChanged({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: a.id });
    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    const items = await resolutions.candidates(ctx, {});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ entityA: a.publicId, entityB: b.publicId, method: "property" });
  });

  it("entity-scoped property blocking finds the pair when the target is the higher id", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions, generation, authority } = setup(db);
    const a = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice", description: "shared bio" }, createdBy: f.userId });
    const b = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob", properties: { name: "Bob", description: "shared bio" }, createdBy: f.userId });

    await generation.entityChanged({ orgId: f.orgId, namespaceId: f.namespaceId, entityId: b.id });
    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    const items = await resolutions.candidates(ctx, {});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ entityA: a.publicId, entityB: b.publicId, method: "property" });
  });

  it("resolve job keys version per generation and dedupe active jobs", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const enqueuer = createResolutionEnqueuer(db);
    const input = { orgId: f.orgId, namespaceId: f.namespaceId, graphId: f.graphId, entityId: 0 };
    const base = `resolve:${f.graphId}:0:async`;

    await expect(enqueuer.submit(input)).resolves.toEqual({ created: true });
    // The first job is still pending: concurrent triggers dedupe.
    await expect(enqueuer.submit(input)).resolves.toEqual({ created: false });
    await sql`update jobs set status = 'succeeded' where queue = 'resolve' and idempotency_key = ${base}`.execute(db);

    // After completion, racing triggers create exactly one next-generation job.
    const race = await Promise.all([enqueuer.submit(input), enqueuer.submit(input)]);
    expect(race.filter((result) => result.created)).toHaveLength(1);
    const keys = await sql<{ idempotency_key: string }>`
      select idempotency_key from jobs where queue = 'resolve' order by id
    `.execute(db);
    expect(keys.rows.map((row) => row.idempotency_key)).toEqual([base, `${base}#2`]);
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
    const decided = await sql<{ status: string; decided_by: string | null }>`
      select status, decided_by from resolution_candidates where public_id = ${candidateId}
    `.execute(db);
    expect(decided.rows[0]).toMatchObject({ status: "accepted", decided_by: String(f.userId) });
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
    const { entities, resolutions, authority } = setup(db);
    const first = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const second = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });
    const candidateId = await candidate(db, f, first.id, second.id);

    await resolutions.reject({
      orgId: f.orgId,
      candidatePublicId: candidateId,
      actorId: f.userId,
      reason: "different people",
    });

    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    await expect(resolutions.candidates(ctx, {})).resolves.toEqual([]);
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

  it("exposes the public-safe decision audit on decided candidates", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions, generation, authority } = setup(db);
    await liveTwin(db, entities, f);
    await generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId });
    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    const items = await resolutions.candidates(ctx, {});
    const publicId = items[0]!.publicId;
    await resolutions.reject({
      orgId: f.orgId,
      candidatePublicId: publicId,
      actorId: f.userId,
      reason: "different people",
    });

    const decided = await resolutions.candidates(ctx, { status: "rejected" });
    const user = await sql<{ public_id: string }>`
      select public_id from users where id = ${f.userId}
    `.execute(db);
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({
      publicId,
      status: "rejected",
      decidedBy: user.rows[0]!.public_id,
      reason: "different people",
    });
    expect(decided[0]!.decidedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // The default list stays proposed-only.
    await expect(resolutions.candidates(ctx, {})).resolves.toEqual([]);
  });

  it("mergeEntities merges into the requested target and records one operation", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const first = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const second = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });

    const result = await resolutions.mergeEntities({
      orgId: f.orgId,
      sourcePublicId: second.publicId,
      intoPublicId: first.publicId,
      actorId: f.userId,
      reason: "same person",
      idempotencyKey: "manual-merge-1",
    });
    expect(result.canonicalPublicId).toBe(first.publicId);
    await expect(entities.resolve(second.id)).resolves.toBe(first.id);
    const ops = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations where idempotency_key = 'manual-merge-1'
    `.execute(db);
    expect(ops.rows[0]!.count).toBe(1);
  });

  it("lists operation history with entity filters and fails closed cross-org", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions, operations } = setup(db);
    const first = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const second = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });
    const third = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Bob", properties: { name: "Bob" }, createdBy: f.userId });
    const relation = await seedRelation(db, f, second, third);
    const candidateId = await candidate(db, f, first.id, second.id);
    const merged = await resolutions.merge({
      orgId: f.orgId,
      candidatePublicId: candidateId,
      actorId: f.userId,
      reason: "same person",
    });
    expect(merged.canonicalPublicId).toBe(first.publicId);

    const authority = fakeAuthority();
    const ctx = await fakeCtx(authority, f.namespaceId, f.orgId);
    const user = await sql<{ public_id: string }>`
      select public_id from users where id = ${f.userId}
    `.execute(db);
    const all = await operations.listOperations(ctx, {});
    const entry = all.find((item) => item.operation.publicId === merged.operationPublicId);
    expect(entry).toBeDefined();
    expect(entry!.actorPublicId).toBe(user.rows[0]!.public_id);
    expect(entry!.operation.operationType).toBe("merge");

    // Both sides of the merge find the operation through the entity filter.
    for (const publicId of [first.publicId, second.publicId]) {
      const scoped = await operations.listOperations(ctx, { entityPublicId: publicId });
      expect(scoped.map((item) => item.operation.publicId)).toContain(merged.operationPublicId);
    }
    const unrelated = await operations.listOperations(ctx, { entityPublicId: third.publicId });
    // The retargeted relation touches the canonical side, not Bob's own history.
    expect(unrelated.map((item) => item.operation.publicId)).not.toContain(merged.operationPublicId);

    const detail = await operations.getOperation(ctx, merged.operationPublicId);
    expect(detail.entry.operation.publicId).toBe(merged.operationPublicId);
    expect(
      detail.changes.some(
        (change) => change.targetPublicId === relation.publicId && change.changeAction === "retarget",
      ),
    ).toBe(true);

    const otherOrg = await fakeCtx(authority, f.namespaceId, 999);
    await expect(
      operations.getOperation(otherOrg, merged.operationPublicId),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(operations.getOperation(ctx, "ghost")).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
  });

  it("candidate summaries are public-safe and unreadable pairs are excluded in SQL", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, generation, operations } = setup(db);
    const { keep, twin } = await liveTwin(db, entities, f);
    await sql`
      insert into entity_aliases (public_id, org_id, namespace_id, entity_id, alias, normalized_alias)
      values (${createId()}, ${f.orgId}, ${f.namespaceId}, ${keep.id}, 'Alicia', 'alicia')
    `.execute(db);
    await generation.generate({ orgId: f.orgId, namespaceId: f.namespaceId });

    const reader = await spaceReader(db, f);
    const aclResolutions = new ResolutionService(
      new PostgresResolutionRepository(db),
      new PostgresResolutionTransactions(db),
      operations,
      reader.authority,
    );
    const items = await aclResolutions.candidates(reader.ctx, {});
    expect(items).toHaveLength(1);
    expect(items[0]!.entityASummary).toEqual({
      publicId: keep.publicId,
      name: "Alice",
      classKey: "person",
      className: "Person",
      aliases: ["Alicia"],
      properties: { name: "Alice" },
      status: "proposed",
      mergedInto: null,
    });
    expect(items[0]!.entityBSummary).toMatchObject({
      publicId: twin.publicId,
      name: "Alice twin",
      aliases: [],
      mergedInto: null,
    });

    // A deny on either side excludes the whole pair, pushed into SQL.
    await grantAcl(db, {
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      resourceType: "entity",
      resourceId: twin.id,
      userId: f.userId,
      effect: "deny",
    });
    await expect(aclResolutions.candidates(reader.ctx, {})).resolves.toEqual([]);
  });

  it("committed merges replay over decision and same-root guards, scoped per namespace", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, resolutions } = setup(db);
    const first = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice", properties: { name: "Alice" }, createdBy: f.userId });
    const second = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alicia", properties: { name: "Alicia" }, createdBy: f.userId });
    const candidateId = await candidate(db, f, first.id, second.id);
    const input = { orgId: f.orgId, candidatePublicId: candidateId, actorId: f.userId, reason: "same person" };

    const merged = await resolutions.merge(input);
    // The candidate is accepted now; the same default key still replays.
    await expect(resolutions.merge(input)).resolves.toEqual(merged);
    await expect(
      resolutions.merge({ ...input, idempotencyKey: "another-key" }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });

    // Both sides share a root after the merge; the recorded result still wins.
    const third = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Carol", properties: { name: "Carol" }, createdBy: f.userId });
    const fourth = await entities.create({ orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Caroline", properties: { name: "Caroline" }, createdBy: f.userId });
    const manualInput = {
      orgId: f.orgId,
      sourcePublicId: fourth.publicId,
      intoPublicId: third.publicId,
      actorId: f.userId,
      reason: "same person",
      idempotencyKey: "replay-manual",
    };
    const manual = await resolutions.mergeEntities(manualInput);
    await expect(resolutions.mergeEntities(manualInput)).resolves.toEqual(manual);
    await expect(
      resolutions.mergeEntities({ ...manualInput, idempotencyKey: "another-key" }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });

    // The same key in another namespace commits its own operation.
    const f2 = await createBoundGraph(db);
    const other = await entities.create({ orgId: f2.orgId, namespaceId: f2.namespaceId, class: "Person", name: "Bob", properties: { name: "Bob" }, createdBy: f2.userId });
    const otherTwin = await entities.create({ orgId: f2.orgId, namespaceId: f2.namespaceId, class: "Person", name: "Bobby", properties: { name: "Bobby" }, createdBy: f2.userId });
    const otherCandidate = await candidate(db, f2, other.id, otherTwin.id);
    const crossNs = await resolutions.merge({
      orgId: f2.orgId,
      candidatePublicId: otherCandidate,
      actorId: f2.userId,
      reason: "same person",
      idempotencyKey: `resolution-merge:${candidateId}`,
    });
    expect(crossNs.operationPublicId).not.toBe(merged.operationPublicId);
    expect(crossNs.canonicalPublicId).toBe(other.publicId);
  });
});
