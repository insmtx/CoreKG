import { sql } from "kysely";
import { expect, it } from "vitest";
import { PostgresOutboxWriter, type Db } from "@corekg/framework";
import { EntityOperationService } from "../src/application/entity-operation-service.js";
import type {
  EntityOperationTransactions,
  RevertResult,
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
import { seedAlias, seedEvidenceLink, seedRelation } from "./support/operation-seeds.js";
import { override, proxyOperations } from "./support/operation-transactions.js";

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

async function person(entities: EntityService, f: BoundGraphFixture, name: string): Promise<Entity> {
  return entities.create({
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    class: "Person",
    name,
    properties: { name },
    createdBy: f.userId,
    status: "published",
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

function revertInput(f: BoundGraphFixture, operationPublicId: string, key: string) {
  return { operationPublicId, idempotencyKey: key, actorId: f.userId, reason: "mistake" };
}

async function operationRow(db: Db, publicId: string) {
  const row = await sql<{
    id: string;
    operation_type: string;
    status: string;
    reverses_operation_id: string | null;
    retry_of_operation_id: string | null;
    reverted_by_operation_id: string | null;
  }>`
    select id, operation_type, status, reverses_operation_id, retry_of_operation_id, reverted_by_operation_id
    from entity_operations where public_id = ${publicId}
  `.execute(db);
  return row.rows[0]!;
}

async function entityRow(db: Db, id: number) {
  const row = await sql<{ status: string; merged_into: string | null; version: number }>`
    select status, merged_into, version from entities where id = ${id}
  `.execute(db);
  return row.rows[0]!;
}

/** Simulates an external authoritative edit: content + version + updated_at move. */
async function touchRelation(db: Db, relationId: number): Promise<void> {
  await sql`
    update relations
    set properties = '{"note":"external edit"}'::jsonb, version = version + 1, updated_at = now()
    where id = ${relationId}
  `.execute(db);
}

describeDb("entity operations: conditional revert", () => {
  const getDb = useTestDb();

  it("full revert restores every object, closes the chain, and allows re-merge", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alicia, bob);
    const alias = await seedAlias(db, f, alicia, "Ali");
    const link = await seedEvidenceLink(db, f, "entity", alicia);
    const merged = await operations.merge(mergeInput(f, alice, alicia, "merge-to-revert"));

    const result = await operations.revert(revertInput(f, merged.operationPublicId, "revert-1"));

    expect(result.operationStatus).toBe("reverted");
    expect(result.conflicts).toEqual([]);
    const restoredTypes = new Set(result.restored.map((target) => target.targetType));
    expect([...restoredTypes].sort()).toEqual(["alias", "entity", "evidence_link", "relation"]);

    const restoredEntity = await entityRow(db, alicia.id);
    expect(restoredEntity.status).toBe("published");
    expect(restoredEntity.merged_into).toBeNull();
    const rel = await sql<{ subject_id: string }>`
      select subject_id from relations where id = ${relation.id}
    `.execute(db);
    expect(Number(rel.rows[0]!.subject_id)).toBe(alicia.id);
    const aliasRow = await sql<{ entity_id: string }>`
      select entity_id from entity_aliases where id = ${alias.id}
    `.execute(db);
    expect(Number(aliasRow.rows[0]!.entity_id)).toBe(alicia.id);
    const mergeNameAliases = await sql<{ count: number }>`
      select count(*)::int as count from entity_aliases where normalized_alias = 'alicia' and source = 'merge'
    `.execute(db);
    expect(mergeNameAliases.rows[0]!.count).toBe(0);
    const linkRow = await sql<{ target_id: string }>`
      select target_id from evidence_links where id = ${link.linkId}
    `.execute(db);
    expect(Number(linkRow.rows[0]!.target_id)).toBe(alicia.id);

    const original = await operationRow(db, merged.operationPublicId);
    expect(original.status).toBe("reverted");
    const reverse = await sql<{
      id: string; operation_type: string; reverses_operation_id: string; retry_of_operation_id: string | null;
    }>`
      select id, operation_type, reverses_operation_id, retry_of_operation_id
      from entity_operations where id = ${original.reverted_by_operation_id}
    `.execute(db);
    expect(reverse.rows[0]!.operation_type).toBe("revert_merge");
    expect(Number(reverse.rows[0]!.reverses_operation_id)).toBe(Number(original.id));
    expect(reverse.rows[0]!.retry_of_operation_id).toBeNull();

    // Legacy audit is gone, so the restored entity can be merged again.
    const audit = await sql<{ count: number }>`
      select count(*)::int as count from entity_merges where merged_id = ${alicia.id}
    `.execute(db);
    expect(audit.rows[0]!.count).toBe(0);
    await expect(operations.merge(mergeInput(f, alice, alicia, "merge-again"))).resolves.toMatchObject({
      canonicalPublicId: alice.publicId,
    });
  });

  it("partial revert keeps conflicts, retries are idempotent, and only full validation restores", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alicia, bob);
    const merged = await operations.merge(mergeInput(f, alice, alicia, "merge-partial"));
    await touchRelation(db, relation.id);

    // First attempt: entity restores, externally edited relation conflicts.
    const first = await operations.revert(revertInput(f, merged.operationPublicId, "revert-partial-1"));
    expect(first.operationStatus).toBe("partially_reverted");
    expect(first.conflicts).toHaveLength(1);
    expect(first.conflicts[0]!.target).toEqual({ targetType: "relation", targetPublicId: relation.publicId });
    expect(first.conflicts[0]!.diff).toMatchObject({ properties: { expected: {} } });
    const edited = await sql<{ properties: Record<string, unknown> }>`
      select properties from relations where id = ${relation.id}
    `.execute(db);
    expect(edited.rows[0]!.properties).toEqual({ note: "external edit" });
    const originalAfterFirst = await operationRow(db, merged.operationPublicId);
    expect(originalAfterFirst.status).toBe("partially_reverted");
    expect(originalAfterFirst.reverted_by_operation_id).toBeNull();
    const entityVersion = (await entityRow(db, alicia.id)).version;
    const reverseCount = async () => {
      const row = await sql<{ count: number }>`
        select count(*)::int as count from entity_operations
        where reverses_operation_id = ${Number(originalAfterFirst.id)}
      `.execute(db);
      return row.rows[0]!.count;
    };
    expect(await reverseCount()).toBe(1);

    // Same-key retry replays the recorded summary: no new reverse op, no version bump.
    const replay = await operations.revert(revertInput(f, merged.operationPublicId, "revert-partial-1"));
    expect(replay).toEqual(first);
    expect(await reverseCount()).toBe(1);
    expect((await entityRow(db, alicia.id)).version).toBe(entityVersion);

    // Content restored but version moved: still conflict, never overwritten.
    const change = await sql<{ after_state: Record<string, unknown>; after_version: string }>`
      select c.after_state, c.after_version from entity_operation_changes c
      join entity_operations o on o.id = c.operation_id
      where o.public_id = ${merged.operationPublicId} and c.target_type = 'relation'
    `.execute(db);
    const after = change.rows[0]!.after_state;
    await sql`
      update relations
      set properties = ${JSON.stringify(after.properties ?? {})}::jsonb,
          updated_at = ${String(after.updatedAt)}::timestamptz
      where id = ${relation.id}
    `.execute(db);
    const second = await operations.revert(revertInput(f, merged.operationPublicId, "revert-partial-2"));
    expect(second.operationStatus).toBe("partially_reverted");
    expect(second.conflicts).toHaveLength(1);
    expect(await reverseCount()).toBe(2);

    // Full restore validation (state + version) passes only now.
    await sql`
      update relations set version = ${Number(change.rows[0]!.after_version)} where id = ${relation.id}
    `.execute(db);
    const third = await operations.revert(revertInput(f, merged.operationPublicId, "revert-partial-3"));
    expect(third.operationStatus).toBe("reverted");
    expect(third.conflicts).toEqual([]);
    expect(await reverseCount()).toBe(3);

    // Every retry is a new reverse op pointing at the original, chained via retry_of.
    const chain = await sql<{ id: string; retry_of_operation_id: string | null }>`
      select id, retry_of_operation_id from entity_operations
      where reverses_operation_id = ${Number(originalAfterFirst.id)} order by id
    `.execute(db);
    expect(chain.rows[0]!.retry_of_operation_id).toBeNull();
    expect(Number(chain.rows[1]!.retry_of_operation_id)).toBe(Number(chain.rows[0]!.id));
    expect(Number(chain.rows[2]!.retry_of_operation_id)).toBe(Number(chain.rows[1]!.id));
    const originalFinal = await operationRow(db, merged.operationPublicId);
    expect(originalFinal.status).toBe("reverted");
    expect(Number(originalFinal.reverted_by_operation_id)).toBe(Number(chain.rows[2]!.id));
    const rel = await sql<{ subject_id: string }>`
      select subject_id from relations where id = ${relation.id}
    `.execute(db);
    expect(Number(rel.rows[0]!.subject_id)).toBe(alicia.id);
  });

  it("rejects reverting a legacy merge without a change set", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const publicId = "legacymerge001";
    await sql`
      update entities set merged_into = ${alice.id}, status = 'merged', version = version + 1
      where id = ${alicia.id}
    `.execute(db);
    await sql`
      insert into entity_merges (public_id, org_id, namespace_id, canonical_id, merged_id, merged_by, reason)
      values (${publicId}, ${f.orgId}, ${f.namespaceId}, ${alice.id}, ${alicia.id}, ${f.userId}, 'legacy')
    `.execute(db);

    await expect(operations.revert(revertInput(f, publicId, "revert-legacy")))
      .rejects.toMatchObject({ code: "conflict", status: 409, message: "operation_not_revertable" });
    await expect(operations.revert(revertInput(f, "doesnotexist00", "revert-unknown")))
      .rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("fails without a reverse operation when nothing can be restored", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alicia, bob);
    const merged = await operations.merge(mergeInput(f, alice, alicia, "merge-all-conflict"));
    // Every touched object moves after the merge, including the canonical skip row.
    for (const id of [alice.id, alicia.id]) {
      await sql`
        update entities set properties = '{"edited":true}'::jsonb, version = version + 1, updated_at = now()
        where id = ${id}
      `.execute(db);
    }
    await touchRelation(db, relation.id);
    // The merge-created alias must conflict too, otherwise its deletion counts as restored.
    await sql`
      update entity_aliases set alias = 'edited', normalized_alias = 'edited'
      where entity_id = ${alice.id} and source = 'merge'
    `.execute(db);

    const error = await operations
      .revert(revertInput(f, merged.operationPublicId, "revert-nothing"))
      .then(() => undefined, (e: unknown) => e);
    expect(error).toMatchObject({ code: "conflict", status: 409 });
    // The conflict diffs reach the caller even though no reverse row is written.
    const details = (error as { details?: { conflicts?: unknown[] } }).details;
    expect(details?.conflicts).toHaveLength(4);
    const original = await operationRow(db, merged.operationPublicId);
    expect(original.status).toBe("completed");
    const reverses = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations where reverses_operation_id = ${Number(original.id)}
    `.execute(db);
    expect(reverses.rows[0]!.count).toBe(0);
    // Object-level conflict projections survive the failed attempt.
    const projections = await sql<{ revert_status: string; revert_result: Record<string, unknown> | null }>`
      select c.revert_status, c.revert_result from entity_operation_changes c
      join entity_operations o on o.id = c.operation_id
      where o.public_id = ${merged.operationPublicId}
    `.execute(db);
    expect(projections.rows).toHaveLength(4);
    for (const row of projections.rows) {
      expect(row.revert_status).toBe("conflict");
      expect(row.revert_result).not.toBeNull();
    }
    // Nothing was overwritten.
    expect((await entityRow(db, alicia.id)).status).toBe("merged");
  });

  it("reverts a split: created siblings disappear and restored children re-merge", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const smith = await person(entities, f, "Alice Smith");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alice, bob);
    await operations.merge(mergeInput(f, alice, smith, "merge-for-split-revert"));
    const split = await operations.split({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      sourcePublicId: alice.publicId,
      splits: [
        { name: "Alice Smith", mergedEntityPublicId: smith.publicId, relations: [relation.publicId] },
        { name: "Alicia" },
      ],
      actorId: f.userId,
      reason: "wrong merge",
      idempotencyKey: "split-to-revert",
    });
    const siblingId = Number((await sql<{ id: string }>`
      select id from entities where namespace_id = ${f.namespaceId} and normalized_name = 'alicia'
    `.execute(db)).rows[0]!.id);

    const result = await operations.revert(revertInput(f, split.operationPublicId, "revert-split"));

    expect(result.operationStatus).toBe("reverted");
    expect(result.conflicts).toEqual([]);
    const child = await entityRow(db, smith.id);
    expect(child.status).toBe("merged");
    expect(Number(child.merged_into)).toBe(alice.id);
    const sibling = await sql<{ count: number }>`
      select count(*)::int as count from entities
      where namespace_id = ${f.namespaceId} and normalized_name = 'alicia'
    `.execute(db);
    expect(sibling.rows[0]!.count).toBe(0);
    const rel = await sql<{ subject_id: string }>`
      select subject_id from relations where id = ${relation.id}
    `.execute(db);
    expect(Number(rel.rows[0]!.subject_id)).toBe(alice.id);
    const original = await operationRow(db, split.operationPublicId);
    expect(original.status).toBe("reverted");
    const reverse = await sql<{ operation_type: string }>`
      select operation_type from entity_operations where id = ${original.reverted_by_operation_id}
    `.execute(db);
    expect(reverse.rows[0]!.operation_type).toBe("revert_split");
    // The re-merged child gets its legacy merge audit back.
    const audit = await sql<{ canonical_id: string }>`
      select canonical_id from entity_merges where merged_id = ${smith.id}
    `.execute(db);
    expect(audit.rows).toHaveLength(1);
    expect(Number(audit.rows[0]!.canonical_id)).toBe(alice.id);
    // Deleting the created sibling emits entity.deleted in the same transaction.
    const deleted = await sql<{ aggregate_id: string }>`
      select aggregate_id from outbox_events
      where namespace_id = ${f.namespaceId} and event_type = 'entity.deleted'
    `.execute(db);
    expect(deleted.rows).toHaveLength(1);
    expect(Number(deleted.rows[0]!.aggregate_id)).toBe(siblingId);
  });

  it("split revert restores dependents before deleting the created sibling", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alice, bob);
    const alias = await seedAlias(db, f, alice, "Al");
    const split = await operations.split({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      sourcePublicId: alice.publicId,
      splits: [{ name: "Alicia", relations: [relation.publicId], aliases: [alias.publicId] }],
      actorId: f.userId,
      reason: "split",
      idempotencyKey: "split-dependents",
    });

    const result = await operations.revert(revertInput(f, split.operationPublicId, "revert-split-dependents"));

    expect(result.operationStatus).toBe("reverted");
    expect(result.conflicts).toEqual([]);
    const sibling = await sql<{ count: number }>`
      select count(*)::int as count from entities
      where namespace_id = ${f.namespaceId} and normalized_name = 'alicia'
    `.execute(db);
    expect(sibling.rows[0]!.count).toBe(0);
    const rel = await sql<{ subject_id: string }>`
      select subject_id from relations where id = ${relation.id}
    `.execute(db);
    expect(Number(rel.rows[0]!.subject_id)).toBe(alice.id);
    const aliasRow = await sql<{ entity_id: string }>`
      select entity_id from entity_aliases where id = ${alias.id}
    `.execute(db);
    expect(Number(aliasRow.rows[0]!.entity_id)).toBe(alice.id);
  });

  it("partial merge revert clears the legacy audit so the entity can be re-merged", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const bob = await person(entities, f, "Bob");
    const relation = await seedRelation(db, f, alicia, bob);
    const merged = await operations.merge(mergeInput(f, alice, alicia, "merge-audit-partial"));
    await touchRelation(db, relation.id);

    const result = await operations.revert(revertInput(f, merged.operationPublicId, "revert-audit-partial"));
    expect(result.operationStatus).toBe("partially_reverted");

    // The merged entity is live again; its audit must not block a re-merge.
    const audit = await sql<{ count: number }>`
      select count(*)::int as count from entity_merges where merged_id = ${alicia.id}
    `.execute(db);
    expect(audit.rows[0]!.count).toBe(0);
    await expect(operations.merge(mergeInput(f, alice, alicia, "merge-after-partial")))
      .resolves.toMatchObject({ canonicalPublicId: alice.publicId });
  });

  it("rejects a merge cleanly when a legacy audit already exists", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    // Orphan audit: the entity is live but a legacy merge row still exists.
    await sql`
      insert into entity_merges (public_id, org_id, namespace_id, canonical_id, merged_id, merged_by, reason)
      values ('legacyaudit001', ${f.orgId}, ${f.namespaceId}, ${alice.id}, ${alicia.id}, ${f.userId}, 'legacy')
    `.execute(db);

    await expect(operations.merge(mergeInput(f, alice, alicia, "merge-orphan-audit")))
      .rejects.toMatchObject({ code: "conflict", status: 409 });
    expect((await entityRow(db, alicia.id)).status).toBe("published");
    const count = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations where namespace_id = ${f.namespaceId}
    `.execute(db);
    expect(count.rows[0]!.count).toBe(0);
  });

  it("replays the committed revert winner that lands after the replay check", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { entities, operations } = services(db);
    const alice = await person(entities, f, "Alice");
    const alicia = await person(entities, f, "Alicia");
    const merged = await operations.merge(mergeInput(f, alice, alicia, "merge-revert-race"));
    const real = new PostgresEntityOperationTransactions(db, new PostgresOutboxWriter());
    // Deterministic interleaving: the winner commits after our replay check,
    // while we read the (now stale) change set, before we take any locks.
    let winner: RevertResult | undefined;
    let fired = false;
    const racing = proxyOperations(real, (ops) =>
      override(ops, {
        listChanges: async (operationId) => {
          if (!fired) {
            fired = true;
            winner = await operations.revert(revertInput(f, merged.operationPublicId, "revert-race"));
          }
          return ops.listChanges(operationId);
        },
      }),
    );
    const { operations: racingOps } = services(db, racing);

    const replay = await racingOps.revert(revertInput(f, merged.operationPublicId, "revert-race"));

    expect(replay).toEqual(winner!);
    const original = await operationRow(db, merged.operationPublicId);
    const reverses = await sql<{ count: number }>`
      select count(*)::int as count from entity_operations where reverses_operation_id = ${Number(original.id)}
    `.execute(db);
    expect(reverses.rows[0]!.count).toBe(1);
  });
});
