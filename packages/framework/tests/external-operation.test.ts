import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "../src/index.js";
import {
  ExternalOperationService,
  ExternalOperationUnknownError,
  externalRequestHash,
} from "../src/operations/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `external_ops_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../..");
const orgId = 1;
const namespaceId = 7;

describe.skipIf(!url)("external operations", () => {
  let db: Db;
  let service: ExternalOperationService;
  let now: Date;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    now = new Date();
    service = new ExternalOperationService({ db, now: () => now });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  beforeEach(async () => {
    await sql`truncate external_operations`.execute(db);
    now = new Date();
  });

  const context = (overrides: Record<string, unknown> = {}) => ({
    orgId,
    namespaceId,
    operationType: "embedding.create",
    operationKey: `op-${randomBytes(4).toString("hex")}`,
    requestHash: externalRequestHash({ texts: ["hello"] }),
    ...overrides,
  });

  it("creates the external_operations schema with required constraints and indexes", async () => {
    const indexes = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where schemaname = ${schema} and tablename = 'external_operations'
    `.execute(db);
    const names = indexes.rows.map((row) => row.indexname);
    for (const name of [
      "uk_external_operations_public_id",
      "uk_external_operations_org_key",
      "idx_external_operations_namespace_status",
      "idx_external_operations_status_lease",
    ]) {
      expect(names, name).toContain(name);
    }
    await expect(
      sql`
        insert into external_operations (
          public_id, org_id, namespace_id, operation_type, operation_key,
          request_hash, status
        ) values ('dup0000000000001', ${orgId}, ${namespaceId}, 't', 'k', 'h', 'bogus')
      `.execute(db),
    ).rejects.toThrow();
  });

  it("replays a succeeded operation for the same key and request hash", async () => {
    const input = context({ pipelineRunId: 11, stepId: 22 });
    let calls = 0;
    const first = await service.execute(input, async () => {
      calls += 1;
      return { uri: "s3://bucket/ir.json" };
    });
    const second = await service.execute(input, async () => {
      calls += 1;
      return { uri: "s3://bucket/other.json" };
    });

    expect(first).toEqual({ uri: "s3://bucket/ir.json" });
    expect(second).toEqual(first);
    expect(calls).toBe(1);
    const rows = await sql<{
      status: string;
      attempts: number;
      pipeline_run_id: string;
      step_id: string;
    }>`
      select status, attempts, pipeline_run_id, step_id from external_operations
      where operation_key = ${input.operationKey}
    `.execute(db);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      status: "succeeded",
      attempts: 1,
      pipeline_run_id: "11",
      step_id: "22",
    });
  });

  it("rejects the same operation key with a different request hash", async () => {
    const input = context();
    await service.execute(input, async () => ({ ok: true }));

    await expect(
      service.execute(
        { ...input, requestHash: externalRequestHash({ texts: ["different"] }) },
        async () => ({ ok: false }),
      ),
    ).rejects.toMatchObject({ status: 409, code: "external_operation_conflict" });
  });

  it("rejects concurrent claims while a running lease is still active", async () => {
    const input = context({ leaseMs: 60_000 });
    const claimed = await service.claim(input);
    expect(claimed.kind).toBe("claimed");

    await expect(service.claim(input)).rejects.toMatchObject({
      status: 409,
      code: "external_operation_in_progress",
    });
  });

  it("marks an expired running lease unknown and never executes it", async () => {
    const input = context({ leaseMs: 1_000 });
    await service.claim(input);
    now = new Date(now.getTime() + 2_000);

    let calls = 0;
    await expect(
      service.execute(input, async () => {
        calls += 1;
        return "should-not-run";
      }),
    ).rejects.toBeInstanceOf(ExternalOperationUnknownError);
    expect(calls).toBe(0);

    const row = await service.findByKey({
      orgId,
      operationKey: input.operationKey,
    });
    expect(row).toMatchObject({ status: "unknown", error: "lease_expired" });
  });

  it("blocks automatic retries of unknown operations until reconciled", async () => {
    const input = context({ leaseMs: 1_000 });
    await service.claim(input);
    now = new Date(now.getTime() + 2_000);
    await expect(service.claim(input)).rejects.toBeInstanceOf(ExternalOperationUnknownError);

    await expect(service.claim(input)).rejects.toBeInstanceOf(ExternalOperationUnknownError);
    expect(await service.listUnknown({ orgId, namespaceId })).toHaveLength(1);

    const reconciled = await service.reconcile({
      orgId,
      operationKey: input.operationKey,
      status: "succeeded",
      resultReference: { uri: "s3://bucket/reconciled.json" },
    });
    expect(reconciled.status).toBe("succeeded");
    expect(await service.listUnknown({ orgId, namespaceId })).toEqual([]);

    let calls = 0;
    const replayed = await service.execute(input, async () => {
      calls += 1;
      return { uri: "s3://bucket/new.json" };
    });
    expect(replayed).toEqual({ uri: "s3://bucket/reconciled.json" });
    expect(calls).toBe(0);
  });

  it("turns thrown errors into unknown by default and allows explicit failed retries", async () => {
    const unknownInput = context();
    let unknownCalls = 0;
    await expect(
      service.execute(unknownInput, async () => {
        unknownCalls += 1;
        throw new Error("connection reset");
      }),
    ).rejects.toBeInstanceOf(ExternalOperationUnknownError);
    expect(unknownCalls).toBe(1);
    expect((await service.findByKey({ orgId, operationKey: unknownInput.operationKey }))?.status).toBe(
      "unknown",
    );

    const failedInput = context();
    await expect(
      service.execute(
        failedInput,
        async () => {
          throw new Error("provider rejected request");
        },
        { onError: "failed" },
      ),
    ).rejects.toThrow("provider rejected request");
    expect((await service.findByKey({ orgId, operationKey: failedInput.operationKey }))?.status).toBe(
      "failed",
    );

    const retried = await service.execute(failedInput, async () => "ok");
    expect(retried).toBe("ok");
    const row = await service.findByKey({ orgId, operationKey: failedInput.operationKey });
    expect(row).toMatchObject({ status: "succeeded", attempts: 2 });
  });

  it("converges a failed operation through reconcile and allows concurrent inserts only once", async () => {
    const input = context();
    await expect(
      service.execute(
        input,
        async () => {
          throw new Error("nope");
        },
        { onError: "failed" },
      ),
    ).rejects.toThrow();
    const converged = await service.reconcile({
      orgId,
      operationKey: input.operationKey,
      status: "failed",
      error: "operator confirmed no side effect",
    });
    expect(converged.error).toBe("operator confirmed no side effect");

    const raceInput = context();
    let calls = 0;
    const results = await Promise.allSettled([
      service.execute(raceInput, async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return "first";
      }),
      service.execute(raceInput, async () => {
        calls += 1;
        return "second";
      }),
    ]);
    expect(calls).toBe(1);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    const rows = await sql<{ count: string; attempts: number }>`
      select count(*) as count, max(attempts) as attempts
      from external_operations where org_id = ${orgId} and operation_key = ${raceInput.operationKey}
    `.execute(db);
    expect(Number(rows.rows[0]!.count)).toBe(1);
    expect(rows.rows[0]!.attempts).toBe(1);
  });
});
