import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import type { Db } from "@corekg/framework";
import { describeDb, useTestDb } from "./support/db.js";
import { createNamespace, type NamespaceFixture } from "./support/fixtures.js";

const token = (): string => randomBytes(6).toString("hex");

async function operationFixture(db: Db): Promise<{ f: NamespaceFixture; operationId: number; changeId: number }> {
  const f = await createNamespace(db);
  const operation = await sql<{ id: string }>`
    insert into entity_operations (public_id, org_id, namespace_id, operation_type, idempotency_key, reason)
    values (${`op${token()}`}, ${f.orgId}, ${f.namespaceId}, 'merge', ${`key-${token()}`}, 'test')
    returning id
  `.execute(db);
  const operationId = Number(operation.rows[0]!.id);
  const change = await sql<{ id: string }>`
    insert into entity_operation_changes (
      operation_id, target_type, target_id, target_public_id, change_action,
      before_state, after_state, before_version, after_version
    ) values (
      ${operationId}, 'entity', 1, 'ent000000001', 'merge',
      ${JSON.stringify({ schemaVersion: 1, status: "published" })}::jsonb,
      ${JSON.stringify({ schemaVersion: 1, status: "merged" })}::jsonb, 1, 2
    )
    returning id
  `.execute(db);
  return { f, operationId, changeId: Number(change.rows[0]!.id) };
}

describeDb("v3.6 entity operation guards migration", () => {
  const getDb = useTestDb();

  it("applies v3.6_0004 and keeps operation business content immutable", async () => {
    const db = getDb();
    const applied = await sql<{ version: string }>`
      select version from v3_schema_migrations
      where version = 'v3.6_0004__guard_entity_operations'
    `.execute(db);
    expect(applied.rows).toHaveLength(1);

    const { operationId, changeId } = await operationFixture(db);
    await expect(
      sql`update entity_operations set reason = 'rewritten' where id = ${operationId}`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`update entity_operations set before_snapshot = '{}'::jsonb where id = ${operationId}`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`delete from entity_operations where id = ${operationId}`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`update entity_operation_changes set before_state = '{}'::jsonb where id = ${changeId}`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`delete from entity_operation_changes where id = ${changeId}`.execute(db),
    ).rejects.toThrow();
  });

  it("constrains lifecycle projections on operations and changes", async () => {
    const db = getDb();
    const { f, operationId, changeId } = await operationFixture(db);

    // Monotonic operation status; no step back, no unknown value.
    await expect(
      sql`update entity_operations set status = 'failed' where id = ${operationId}`.execute(db),
    ).rejects.toThrow();
    await sql`
      update entity_operations set status = 'partially_reverted', revert_status = 'conflict'
      where id = ${operationId}
    `.execute(db);
    await expect(
      sql`update entity_operations set status = 'completed' where id = ${operationId}`.execute(db),
    ).rejects.toThrow();
    // reverted_by_operation_id requires the reverted status.
    const other = await sql<{ id: string }>`
      insert into entity_operations (public_id, org_id, namespace_id, operation_type, idempotency_key)
      values (${`op${token()}`}, ${f.orgId}, ${f.namespaceId}, 'revert_merge', ${`key-${token()}`})
      returning id
    `.execute(db);
    const otherId = Number(other.rows[0]!.id);
    await expect(
      sql`update entity_operations set reverted_by_operation_id = ${otherId} where id = ${operationId}`.execute(db),
    ).rejects.toThrow();
    await sql`
      update entity_operations set status = 'reverted', revert_status = 'restored', reverted_by_operation_id = ${otherId}
      where id = ${operationId}
    `.execute(db);
    await expect(
      sql`update entity_operations set status = 'partially_reverted' where id = ${operationId}`.execute(db),
    ).rejects.toThrow();

    // Change projections: pending -> conflict -> restored, restored terminal.
    await sql`
      update entity_operation_changes set revert_status = 'conflict', revert_result = '{"diff":{}}'::jsonb
      where id = ${changeId}
    `.execute(db);
    await sql`
      update entity_operation_changes set revert_status = 'restored', revert_result = '{"restored":true}'::jsonb
      where id = ${changeId}
    `.execute(db);
    await expect(
      sql`update entity_operation_changes set revert_status = 'conflict' where id = ${changeId}`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`update entity_operation_changes set revert_result = null where id = ${changeId}`.execute(db),
    ).rejects.toThrow();
  });

  it("allows one change row per operation target", async () => {
    const db = getDb();
    const { operationId } = await operationFixture(db);
    await expect(
      sql`
        insert into entity_operation_changes (
          operation_id, target_type, target_id, target_public_id, change_action
        ) values (${operationId}, 'entity', 1, 'ent000000001', 'skip')
      `.execute(db),
    ).rejects.toThrow();
    await sql`
      insert into entity_operation_changes (
        operation_id, target_type, target_id, target_public_id, change_action
      ) values (${operationId}, 'entity', 2, 'ent000000002', 'skip')
    `.execute(db);
  });
});
