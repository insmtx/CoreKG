import { sql } from "kysely";
import { expect, it } from "vitest";
import { PostgresOutboxWriter, type Db } from "@corekg/framework";
import { EntityOperationService } from "../src/application/entity-operation-service.js";
import type {
  EntityOperationRepository,
  EntityOperationResult,
  EntityOperationTransactions,
} from "../src/application/entity-operation-ports.js";
import { EntityService } from "../src/application/entity-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import type { Entity } from "../src/domain/entity.js";
import { PostgresEntityOperationTransactions } from "../src/infrastructure/postgres-entity-operation.repository.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { dbAuthority } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph, type BoundGraphFixture } from "./support/fixtures.js";
import {
  seedAlias,
  seedEvent,
  seedEvidenceLink,
  seedFact,
  seedLegacyRelationType,
  seedRelation,
} from "./support/operation-seeds.js";
import { override, proxyOperations, proxyScope } from "./support/operation-transactions.js";

function services(db: Db, transactions?: EntityOperationTransactions) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entities = new EntityService(new PostgresEntityRepository(db), ontology, dbAuthority(db), new PostgresEntityTransactions(db));
  const operations = new EntityOperationService(
    transactions ?? new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter()),
    ontology,
  );
  return { entities, operations };
}

async function person(
  entities: EntityService,
  f: BoundGraphFixture,
  name: string,
  visibility: "space" | "restricted" = "space",
): Promise<Entity> {
  return entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Person",
    name,
    properties: { name },
    createdBy: f.userId,
    status: "published",
    visibility,
  });
}

function mergeInput(f: BoundGraphFixture, canonical: Entity, merged: Entity, key: string) {
  return {
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    canonicalPublicId: canonical.publicId,
    mergedPublicId: merged.publicId,
    actorId: f.userId,
    reason: "same person",
    idempotencyKey: key,
  };
}

async function entityRow(db: Db, id: number) {
  const row = await sql<{ status: string; merged_into: string | null; version: number }>`
    select status, merged_into, version from entities where id = ${id}
  `.execute(db);
  return row.rows[0]!;
}

describeDb("entity operations: merge/split", () => {
  const getDb = useTestDb();

  it("merge retargets relations/facts/events/aliases/evidence with full before/after and versions", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alicia, bob);
    const fact = await seedFact(db, f, alicia, "title", "engineer");
    const event = await seedEvent(db, f, alicia);
    const alias = await seedAlias(db, f, alicia, "Ali");
    const entityLink = await seedEvidenceLink(db, f, "entity", alicia);
    const relationLink = await seedEvidenceLink(db, f, "relation", relation);
    const before = await entityRow(db, alicia.id);

    const result = await operations.merge(mergeInput(f, alice, alicia, "merge-full"));

    expect(result.canonicalPublicId).toBe(alice.publicId);
    const actions = result.affected.map((change) => `${change.targetType}:${change.action}`);
    expect(actions).toContain("entity:merge");
    expect(actions).toContain("relation:retarget");
    expect(actions).toContain("fact:retarget");
    expect(actions).toContain("event:retarget");
    expect(actions).toContain("alias:migrate");
    expect(actions).toContain("alias:create");
    expect(actions).toContain("evidence_link:retarget");

    const after = await entityRow(db, alicia.id);
    expect(after.status).toBe("merged");
    expect(Number(after.merged_into)).toBe(alice.id);
    expect(after.version).toBe(before.version + 1);
    for (const [table, id] of [
      ["relations", relation.id],
      ["facts", fact.id],
      ["events", event.id],
    ] as const) {
      const row = await sql<{ subject_id: string }>`
        select subject_id from ${sql.table(table)} where id = ${id}
      `.execute(db);
      expect(Number(row.rows[0]!.subject_id)).toBe(alice.id);
    }
    const movedAlias = await sql<{ entity_id: string }>`
      select entity_id from entity_aliases where id = ${alias.id}
    `.execute(db);
    expect(Number(movedAlias.rows[0]!.entity_id)).toBe(alice.id);
    const mergeNameAlias = await sql<{ count: number }>`
      select count(*)::int as count from entity_aliases
      where entity_id = ${alice.id} and normalized_alias = 'alicia' and source = 'merge'
    `.execute(db);
    expect(mergeNameAlias.rows[0]!.count).toBe(1);
    for (const linkId of [entityLink.linkId, relationLink.linkId]) {
      const row = await sql<{ target_type: string; target_id: string }>`
        select target_type, target_id from evidence_links where id = ${linkId}
      `.execute(db);
      if (row.rows[0]!.target_type === "entity") {
        expect(Number(row.rows[0]!.target_id)).toBe(alice.id);
      }
    }

    // Change set: immutable before/after snapshots with versions for versioned objects.
    const changes = await sql<{
      target_type: string;
      change_action: string;
      before_state: Record<string, unknown> | null;
      after_state: Record<string, unknown> | null;
      before_version: string | null;
      after_version: string | null;
    }>`
      select c.target_type, c.change_action, c.before_state, c.after_state, c.before_version, c.after_version
      from entity_operation_changes c
      join entity_operations o on o.id = c.operation_id
      where o.public_id = ${result.operationPublicId}
    `.execute(db);
    const entityChange = changes.rows.find((c) => c.target_type === "entity" && c.change_action === "merge")!;
    expect(entityChange.before_state!.status).toBe("published");
    expect(entityChange.after_state!.status).toBe("merged");
    expect(Number(entityChange.after_version)).toBe(Number(entityChange.before_version) + 1);
    const relationChange = changes.rows.find((c) => c.target_type === "relation")!;
    expect(relationChange.before_state!.subjectPublicId).toBe(alicia.publicId);
    expect(relationChange.after_state!.subjectPublicId).toBe(alice.publicId);
    expect(Number(relationChange.after_version)).toBe(Number(relationChange.before_version) + 1);

    // Outbox events share the merge transaction.
    const events = await sql<{ event_type: string }>`
      select event_type from outbox_events
      where namespace_id = ${f.namespaceId} and event_type in ('entity.merged', 'entity.updated')
    `.execute(db);
    expect(events.rows.map((row) => row.event_type).sort()).toEqual(["entity.merged", "entity.updated"]);
  });

  it("rejects deprecated entities and self-merge", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const retired = await person(entities, f, "Retired");
    await sql`update entities set status = 'deprecated' where id = ${retired.id}`.execute(db);
    await expect(operations.merge(mergeInput(f, alice, retired, "merge-deprecated")))
      .rejects.toMatchObject({ code: "conflict", status: 409 });
    await expect(operations.merge(mergeInput(f, alice, alice, "merge-self")))
      .rejects.toMatchObject({ code: "conflict", status: 409 });
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(count.rows[0]!.count).toBe(0);
  });

  it("rolls back the whole merge when a repository write fails mid-transaction", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    // Inject a failure after the object writes, before the change set lands.
    const failing: EntityOperationTransactions = {
      run: (fn, options) =>
        real.run(async (scope) => {
          const operations: EntityOperationRepository = new Proxy(scope.operations, {
            get(target, prop, receiver) {
              if (prop === "insertChanges") {
                return async () => {
                  throw new Error("injected repository failure");
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return fn({ ...scope, operations });
        }, options),
    };
    const { entities, operations } = services(db, failing);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alicia, bob);

    await expect(operations.merge(mergeInput(f, alice, alicia, "merge-fail")))
      .rejects.toThrow("injected repository failure");

    expect((await entityRow(db, alicia.id)).merged_into).toBeNull();
    expect((await entityRow(db, alicia.id)).status).toBe("published");
    const rel = await sql<{ subject_id: string; version: number }>`
      select subject_id, version from relations where id = ${relation.id}
    `.execute(db);
    expect(Number(rel.rows[0]!.subject_id)).toBe(alicia.id);
    const counts = await sql<{ operations: number; changes: number; outbox: number }>`
      select
        (select count(*) from entity_operations where namespace_id = ${f.namespaceId})::int as operations,
        (select count(*) from entity_operation_changes c
          join entity_operations o on o.id = c.operation_id
          where o.namespace_id = ${f.namespaceId})::int as changes,
        (select count(*) from outbox_events
          where namespace_id = ${f.namespaceId}
            and event_type in ('entity.merged', 'entity.updated'))::int as outbox
    `.execute(db);
    expect(counts.rows[0]).toEqual({ operations: 0, changes: 0, outbox: 0 });
  });

  it("replays the recorded operation for the same idempotency key", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");

    const first = await operations.merge(mergeInput(f, alice, alicia, "merge-replay"));
    const versionAfterFirst = (await entityRow(db, alicia.id)).version;
    const second = await operations.merge(mergeInput(f, alice, alicia, "merge-replay"));

    expect(second.operationPublicId).toBe(first.operationPublicId);
    expect((await entityRow(db, alicia.id)).version).toBe(versionAfterFirst);
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations
      where namespace_id = ${f.namespaceId} and idempotency_key = 'merge-replay'
    `.execute(db);
    expect(count.rows[0]!.count).toBe(1);
  });

  it("concurrent same-key merges produce exactly one operation", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");

    const results = await Promise.all([
      operations.merge(mergeInput(f, alice, alicia, "merge-race")),
      operations.merge(mergeInput(f, alice, alicia, "merge-race")),
    ]);
    expect(results[0]!.operationPublicId).toBe(results[1]!.operationPublicId);
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations
      where namespace_id = ${f.namespaceId} and idempotency_key = 'merge-race'
    `.execute(db);
    expect(count.rows[0]!.count).toBe(1);
  });

  it("replays the committed winner that lands between the replay check and the entity read", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    // Deterministic interleaving: the winner commits after our initial replay
    // check and before our first entity read, so the read sees a merged entity.
    let winner: EntityOperationResult | undefined;
    let fired = false;
    const racing = proxyScope(real, (scope) => ({
      ...scope,
      entities: override(scope.entities, {
        findByPublicId: async (orgId, publicId) => {
          if (!fired) {
            fired = true;
            winner = await operations.merge(mergeInput(f, alice, alicia, "merge-prelock-race"));
          }
          return scope.entities.findByPublicId(orgId, publicId);
        },
      }),
    }));
    const { operations: racingOps } = services(db, racing);

    const replay = await racingOps.merge(mergeInput(f, alice, alicia, "merge-prelock-race"));

    expect(replay.operationPublicId).toBe(winner!.operationPublicId);
    expect(replay.canonicalPublicId).toBe(alice.publicId);
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations
      where namespace_id = ${f.namespaceId} and idempotency_key = 'merge-prelock-race'
    `.execute(db);
    expect(count.rows[0]!.count).toBe(1);
  });

  it("replays the committed split winner that lands before target resolution", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const input = {
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      sourcePublicId: alice.publicId,
      splits: [{ name: "Alicia" }],
      actorId: f.userId,
      reason: "split",
      idempotencyKey: "split-prelock-race",
    };
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    let winner: EntityOperationResult | undefined;
    let fired = false;
    const racing = proxyScope(real, (scope) => ({
      ...scope,
      entities: override(scope.entities, {
        findByPublicId: async (orgId, publicId) => {
          if (!fired) {
            fired = true;
            winner = await operations.split(input);
          }
          return scope.entities.findByPublicId(orgId, publicId);
        },
      }),
    }));
    const { operations: racingOps } = services(db, racing);

    const replay = await racingOps.split(input);

    expect(replay.operationPublicId).toBe(winner!.operationPublicId);
    const counts = await sql<{ operations: number; siblings: number }>`
      select
        (select count(*) from entity_operations
          where namespace_id = ${f.namespaceId} and idempotency_key = 'split-prelock-race')::int as operations,
        (select count(*) from entities
          where namespace_id = ${f.namespaceId} and normalized_name = 'alicia')::int as siblings
    `.execute(db);
    expect(counts.rows[0]).toEqual({ operations: 1, siblings: 1 });
  });

  it("deprecates self-loops and overlapping duplicate relations, keeping the first published", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    const kept = await seedRelation(db, f, alice, bob);
    const duplicate = await seedRelation(db, f, alicia, bob);
    // Becomes a self-loop once alicia retargets onto alice; must be deprecated, not written.
    const selfLoop = await seedRelation(db, f, alicia, alice);

    await operations.merge(mergeInput(f, alice, alicia, "merge-duplicates"));

    const rows = await sql<{ id: string; status: string; subject_id: string; object_id: string }>`
      select id, status, subject_id, object_id from relations where id in (${kept.id}, ${duplicate.id}, ${selfLoop.id})
    `.execute(db);
    const byId = new Map(rows.rows.map((row) => [Number(row.id), row]));
    expect(byId.get(kept.id)!.status).toBe("published");
    expect(byId.get(duplicate.id)!.status).toBe("deprecated");
    expect(byId.get(selfLoop.id)!.status).toBe("deprecated");
  });

  it("marks overlapping facts with different values conflicted without overwriting", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const canonicalFact = await seedFact(db, f, alice, "title", "engineer");
    const mergedFact = await seedFact(db, f, alicia, "title", "manager");

    const result = await operations.merge(mergeInput(f, alice, alicia, "merge-fact-conflict"));

    expect(result.affected.some((c) => c.targetType === "fact" && c.action === "conflict")).toBe(true);
    const rows = await sql<{ id: string; status: string; object_value: string }>`
      select id, status, object_value from facts where id in (${canonicalFact.id}, ${mergedFact.id})
    `.execute(db);
    const byId = new Map(rows.rows.map((row) => [Number(row.id), row]));
    expect(byId.get(canonicalFact.id)!.status).toBe("published");
    expect(byId.get(canonicalFact.id)!.object_value).toBe("engineer");
    expect(byId.get(mergedFact.id)!.status).toBe("conflicted");
    expect(byId.get(mergedFact.id)!.object_value).toBe("manager");
  });

  it("migrates unique aliases and skips the merge-name alias when it collides", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    // The merged entity's name collides with an existing canonical alias; aliases
    // are namespace-unique, so the merge-name alias must not be created twice.
    const alicia = await person(entities, f, "Shared");
    await seedAlias(db, f, alice, "Shared");
    const unique = await seedAlias(db, f, alicia, "Unique Ali");

    const result = await operations.merge(mergeInput(f, alice, alicia, "merge-alias-conflict"));

    expect(result.affected.some((c) => c.targetType === "alias" && c.action === "migrate")).toBe(true);
    expect(result.affected.some((c) => c.targetType === "alias" && c.action === "create")).toBe(false);
    const remaining = await sql<{ id: string; entity_id: string; source: string }>`
      select id, entity_id, source from entity_aliases where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(remaining.rows).toHaveLength(2);
    const moved = remaining.rows.find((row) => Number(row.id) === unique.id)!;
    expect(Number(moved.entity_id)).toBe(alice.id);
    expect(remaining.rows.some((row) => row.source === "merge")).toBe(false);
  });

  it("split restores the pre-merge status, creates bound siblings, and migrates selected objects", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice", "restricted");
    const smith = await person(entities, f, "Alice Smith");
    const bob = await person(entities, f, "Bob");
    const movedRelation = await seedRelation(db, f, alice, bob);
    const keptRelation = await seedRelation(db, f, alice, bob);
    // Non-overlapping validity so the merge keeps both; only the selected one moves.
    await sql`
      update relations set valid_from = now() - interval '2 days', valid_to = now() - interval '1 day'
      where id = ${keptRelation.id}
    `.execute(db);
    const movedAlias = await seedAlias(db, f, alice, "Al");
    await operations.merge(mergeInput(f, alice, smith, "merge-before-split"));

    const result = await operations.split({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      sourcePublicId: alice.publicId,
      splits: [
        {
          name: "Alice Smith",
          mergedEntityPublicId: smith.publicId,
          relations: [movedRelation.publicId],
          aliases: [movedAlias.publicId],
        },
        { name: "Alicia" },
      ],
      actorId: f.userId,
      reason: "not the same person",
      idempotencyKey: "split-full",
    });

    // Restored child keeps its pre-merge status, not a hardcoded one.
    const restored = await entityRow(db, smith.id);
    expect(restored.status).toBe("published");
    expect(restored.merged_into).toBeNull();
    // Selected objects moved to the restored child; unselected stay on source.
    const moved = await sql<{ subject_id: string }>`
      select subject_id from relations where id = ${movedRelation.id}
    `.execute(db);
    expect(Number(moved.rows[0]!.subject_id)).toBe(smith.id);
    const kept = await sql<{ subject_id: string }>`
      select subject_id from relations where id = ${keptRelation.id}
    `.execute(db);
    expect(Number(kept.rows[0]!.subject_id)).toBe(alice.id);
    const aliasRow = await sql<{ entity_id: string }>`
      select entity_id from entity_aliases where id = ${movedAlias.id}
    `.execute(db);
    expect(Number(aliasRow.rows[0]!.entity_id)).toBe(smith.id);
    // New sibling inherits visibility and the current bound EOV.
    const sibling = await sql<{ visibility: string; effective_ontology_version_id: string; status: string }>`
      select visibility, effective_ontology_version_id, status from entities
      where namespace_id = ${f.namespaceId} and normalized_name = 'alicia'
    `.execute(db);
    expect(sibling.rows[0]!.visibility).toBe("restricted");
    expect(Number(sibling.rows[0]!.effective_ontology_version_id)).toBe(f.eovId);
    expect(result.affected.some((c) => c.targetType === "entity" && c.action === "create")).toBe(true);
    // Legacy split audit stays in the same transaction.
    const audit = await sql<{ split_ids: string[] }>`
      select split_ids from entity_splits where source_entity_id = ${alice.id}
    `.execute(db);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.split_ids).toHaveLength(2);
    // The created sibling emits entity.created in the same transaction
    // (fixture entities created via EntityService emit their own).
    const siblingId = Number((await sql<{ id: string }>`
      select id from entities where namespace_id = ${f.namespaceId} and normalized_name = 'alicia'
    `.execute(db)).rows[0]!.id);
    const created = await sql<{ aggregate_id: string }>`
      select aggregate_id from outbox_events
      where namespace_id = ${f.namespaceId} and event_type = 'entity.created'
        and aggregate_id = ${String(siblingId)}
    `.execute(db);
    expect(created.rows).toHaveLength(1);
    expect(Number(created.rows[0]!.aggregate_id)).toBe(siblingId);
  });

  it("skips the merge-name alias when a third entity already holds it", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const charlie = await person(entities, f, "Charlie");
    // Aliases are namespace-unique; the merged name belongs to a third entity.
    const thirdParty = await seedAlias(db, f, charlie, "Alicia");
    const unique = await seedAlias(db, f, alicia, "Ali");

    const result = await operations.merge(mergeInput(f, alice, alicia, "merge-third-party-alias"));

    expect(result.affected.some((c) => c.targetType === "alias" && c.action === "migrate")).toBe(true);
    expect(result.affected.some((c) => c.targetType === "alias" && c.action === "create")).toBe(false);
    const holder = await sql<{ entity_id: string }>`
      select entity_id from entity_aliases where id = ${thirdParty.id}
    `.execute(db);
    expect(Number(holder.rows[0]!.entity_id)).toBe(charlie.id);
    const moved = await sql<{ entity_id: string }>`
      select entity_id from entity_aliases where id = ${unique.id}
    `.execute(db);
    expect(Number(moved.rows[0]!.entity_id)).toBe(alice.id);
    expect((await entityRow(db, alicia.id)).status).toBe("merged");
  });

  it("revalidates the canonical entity after locking (status change)", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    // Simulate a concurrent writer deprecating the canonical between the
    // pre-lock read and the post-lock snapshot, inside the same transaction.
    let fired = false;
    const racing = proxyOperations(real, (ops) =>
      override(ops, {
        loadState: async (type, id) => {
          if (!fired && type === "entity" && id === alice.id) {
            fired = true;
            const state = await ops.loadState(type, id);
            await ops.applyState("entity", id, { ...state!, status: "deprecated" }, Number(state!.version));
          }
          return ops.loadState(type, id);
        },
      }),
    );
    const { operations } = services(db, racing);

    await expect(operations.merge(mergeInput(f, alice, alicia, "merge-canonical-race")))
      .rejects.toMatchObject({ code: "conflict", status: 409 });
    expect((await entityRow(db, alice.id)).status).toBe("published");
    expect((await entityRow(db, alicia.id)).status).toBe("published");
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(count.rows[0]!.count).toBe(0);
  });

  it("revalidates the canonical entity after locking (class change)", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    const racing = proxyOperations(real, (ops) =>
      override(ops, {
        loadState: async (type, id) => {
          const state = await ops.loadState(type, id);
          if (type === "entity" && id === alice.id && state !== undefined) {
            return { ...state, classKey: "other-class" };
          }
          return state;
        },
      }),
    );
    const { operations } = services(db, racing);

    await expect(operations.merge(mergeInput(f, alice, alicia, "merge-canonical-class")))
      .rejects.toMatchObject({ code: "conflict", status: 409 });
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(count.rows[0]!.count).toBe(0);
  });

  it("replays the same-key winner when a lock target disappeared", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const winner = await operations.merge(mergeInput(f, alice, alicia, "merge-lock-race"));

    const bob = await person(entities, f, "Bob");
    const carol = await person(entities, f, "Carol");
    await seedAlias(db, f, bob, "Bobby");
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    // The winner commits after our initial idempotency check and dropped an
    // alias we gathered; the lock failure must replay it, not 409.
    let keyChecks = 0;
    let aliasLockDenied = false;
    const racing = proxyOperations(real, (ops) =>
      override(ops, {
        findOperationByIdempotencyKey: async (namespaceId, key) => {
          keyChecks += 1;
          if (keyChecks === 1) return undefined;
          return ops.findOperationByIdempotencyKey(namespaceId, key);
        },
        lockTarget: async (type, id) => {
          if (type === "alias" && !aliasLockDenied) {
            aliasLockDenied = true;
            return false;
          }
          return ops.lockTarget(type, id);
        },
      }),
    );
    const { operations: racingOps } = services(db, racing);

    const replay = await racingOps.merge(mergeInput(f, bob, carol, "merge-lock-race"));
    expect(replay.operationPublicId).toBe(winner.operationPublicId);
    expect((await entityRow(db, bob.id)).status).toBe("published");
    expect((await entityRow(db, carol.id)).status).toBe("published");
  });

  it("keeps same-endpoint relations of different legacy types apart", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    // Legacy types have relation_key NULL; dedup must fall back to the type id.
    const knows = await seedLegacyRelationType(db, f.localOntologyId, "KNOWS");
    const worksWith = await seedLegacyRelationType(db, f.localOntologyId, "WORKS_WITH");
    const kept = await seedRelation(db, f, alicia, bob, knows);
    const otherType = await seedRelation(db, f, alice, bob, worksWith);
    const sameTypeDuplicate = await seedRelation(db, f, alicia, bob, knows);

    await operations.merge(mergeInput(f, alice, alicia, "merge-legacy-types"));

    const rows = await sql<{ id: string; status: string; subject_id: string }>`
      select id, status, subject_id from relations
      where id in (${kept.id}, ${otherType.id}, ${sameTypeDuplicate.id})
    `.execute(db);
    const byId = new Map(rows.rows.map((row) => [Number(row.id), row]));
    expect(byId.get(kept.id)!.status).toBe("published");
    expect(Number(byId.get(kept.id)!.subject_id)).toBe(alice.id);
    expect(byId.get(otherType.id)!.status).toBe("published");
    expect(byId.get(sameTypeDuplicate.id)!.status).toBe("deprecated");
  });

  it("retries deadlock and serialization failures and still lands one operation", async () => {
    const db = getDb();
    for (const code of ["40P01", "40001"]) {
      const f = await createBoundGraph(db);
      const { entities } = services(db);
      const alice = await person(entities, f, "Alice");
      const alicia = await person(entities, f, "Alicia");
      const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
      let injected = false;
      const flaky = proxyOperations(real, (ops) =>
        override(ops, {
          insertChanges: async (operationId, changes) => {
            if (!injected) {
              injected = true;
              throw Object.assign(new Error("injected serialization failure"), { code });
            }
            return ops.insertChanges(operationId, changes);
          },
        }),
      );
      const { operations } = services(db, flaky);

      await operations.merge(mergeInput(f, alice, alicia, `merge-retry-${code}`));

      expect((await entityRow(db, alicia.id)).status).toBe("merged");
      const count = await sql<{ count: number }>`
        select count(*)::int as count from entity_operations
        where namespace_id = ${f.namespaceId} and idempotency_key = ${`merge-retry-${code}`}
      `.execute(db);
      expect(count.rows[0]!.count).toBe(1);
    }
  });

  it("replays the same-key winner when the operation insert loses the idempotency race", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const winner = await operations.merge(mergeInput(f, alice, alicia, "merge-insert-race"));

    const bob = await person(entities, f, "Bob");
    const carol = await person(entities, f, "Carol");
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    let keyChecks = 0;
    let insertFailed = false;
    const racing = proxyOperations(real, (ops) =>
      override(ops, {
        findOperationByIdempotencyKey: async (namespaceId, key) => {
          keyChecks += 1;
          if (keyChecks === 1) return undefined;
          return ops.findOperationByIdempotencyKey(namespaceId, key);
        },
        insertOperation: async (input) => {
          if (!insertFailed) {
            insertFailed = true;
            throw Object.assign(new Error("duplicate key value violates unique constraint"), {
              code: "23505",
              constraint: "uk_entity_operations_namespace_idempotency",
            });
          }
          return ops.insertOperation(input);
        },
      }),
    );
    const { operations: racingOps } = services(db, racing);

    const replay = await racingOps.merge(mergeInput(f, bob, carol, "merge-insert-race"));
    expect(replay.operationPublicId).toBe(winner.operationPublicId);
    expect((await entityRow(db, carol.id)).status).toBe("published");
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations
      where namespace_id = ${f.namespaceId} and idempotency_key = 'merge-insert-race'
    `.execute(db);
    expect(count.rows[0]!.count).toBe(1);
  });

  it("rolls back the whole split when the legacy audit write fails", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    const failing = proxyScope(real, (scope) => ({
      ...scope,
      resolutions: override(scope.resolutions, {
        insertSplit: async () => {
          throw new Error("injected split audit failure");
        },
      }),
    }));
    const { entities, operations } = services(db, failing);
    const alice = await person(entities, f, "Alice");

    await expect(operations.split({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      sourcePublicId: alice.publicId,
      splits: [{ name: "Alicia" }],
      actorId: f.userId,
      reason: "split",
      idempotencyKey: "split-fail",
    })).rejects.toThrow("injected split audit failure");

    const sibling = await sql<{ count: number }>`
      select count(*)::int as count from entities
      where namespace_id = ${f.namespaceId} and normalized_name = 'alicia'
    `.execute(db);
    expect(sibling.rows[0]!.count).toBe(0);
    // Alice's own creation event committed before the split; the failed split
    // must leave no operation row and no sibling created event behind.
    const counts = await sql<{ operations: number; outbox: number }>`
      select
        (select count(*) from entity_operations where namespace_id = ${f.namespaceId})::int as operations,
        (select count(*) from outbox_events
          where namespace_id = ${f.namespaceId} and event_type = 'entity.created'
            and aggregate_id <> ${String(alice.id)})::int as outbox
    `.execute(db);
    expect(counts.rows[0]).toEqual({ operations: 0, outbox: 0 });
  });

  it("rejects selecting the same object for two split targets", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alice, bob);

    await expect(operations.split({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      sourcePublicId: alice.publicId,
      splits: [
        { name: "Alicia", relations: [relation.publicId] },
        { name: "Alicia II", relations: [relation.publicId] },
      ],
      actorId: f.userId,
      reason: "split",
      idempotencyKey: "split-overlap",
    })).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });
});
