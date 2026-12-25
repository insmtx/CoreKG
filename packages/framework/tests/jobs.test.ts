import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ExternalOperationUnknownError,
  createDb,
  destroyDb,
  runMigrations,
  type Db,
} from "../src/index.js";
import { JobRuntime } from "../src/jobs/job-runtime.js";
import type { Job, JobHandler } from "../src/jobs/types.js";
import { PostgresJobQueue } from "../src/jobs/postgres-job-queue.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `jobs_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../..");

describe.skipIf(!url)("postgres job runtime", () => {
  let db: Db;
  let queue: PostgresJobQueue;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    queue = new PostgresJobQueue(db, { leaseMs: 30_000 });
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
    await sql`truncate jobs`.execute(db);
  });

  async function statusOf(id: number): Promise<string> {
    const result = await sql<{ status: string }>`
      select status from jobs where id = ${id}
    `.execute(db);
    return result.rows[0]!.status;
  }

  function runtime(handlers: Record<string, JobHandler>): JobRuntime {
    return new JobRuntime({
      queue,
      workerId: "worker-1",
      queues: ["parse"],
      concurrency: 4,
      pollIntervalMs: 50,
      backoffMs: () => 0,
      handlers,
    });
  }

  it("lists jobs by org and namespace with filters and cursor pagination", async () => {
    const older = await queue.submit({
      queue: "parse",
      jobType: "parse.document",
      orgId: 1,
      namespaceId: 7,
      idempotencyKey: "old",
    });
    const failed = await queue.submit({
      queue: "index",
      jobType: "index.version",
      orgId: 1,
      namespaceId: 7,
      idempotencyKey: "failed",
    });
    await queue.submit({
      queue: "parse",
      jobType: "parse.document",
      orgId: 1,
      namespaceId: 8,
      idempotencyKey: "other-ns",
    });
    await queue.submit({
      queue: "parse",
      jobType: "parse.document",
      orgId: 2,
      namespaceId: 7,
      idempotencyKey: "other-org",
    });
    await queue.claim({ queues: ["index"], workerId: "w1", limit: 1 });
    await queue.fail(failed.job.id, "boom", "w1");

    const all = await queue.list({ orgId: 1, namespaceId: 7, limit: 10 });
    expect(all.items.map((job) => job.id)).toEqual([failed.job.id, older.job.id]);
    expect(all.nextCursor).toBeNull();

    const filtered = await queue.list({
      orgId: 1,
      namespaceId: 7,
      queue: "index",
      jobType: "index.version",
      status: "failed",
      limit: 10,
    });
    expect(filtered.items.map((job) => job.id)).toEqual([failed.job.id]);
    expect(filtered.items[0]!.lastError).toBe("boom");

    const first = await queue.list({ orgId: 1, namespaceId: 7, limit: 1 });
    expect(first.items.map((job) => job.id)).toEqual([failed.job.id]);
    expect(first.nextCursor).toBe(String(failed.job.id));
    const second = await queue.list({
      orgId: 1,
      namespaceId: 7,
      limit: 1,
      cursor: Number(first.nextCursor),
    });
    expect(second.items.map((job) => job.id)).toEqual([older.job.id]);
    expect(second.nextCursor).toBeNull();
  });

  it("returns the existing job for a repeated idempotency key", async () => {
    const first = await queue.submit({
      queue: "parse",
      jobType: "parse.document",
      idempotencyKey: "parse:1",
    });
    const second = await queue.submit({
      queue: "parse",
      jobType: "parse.document",
      idempotencyKey: "parse:1",
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
  });

  it("stores namespace id", async () => {
    const submitted = await queue.submit({
      queue: "parse",
      jobType: "parse.document",
      orgId: 1,
      namespaceId: 7,
    });
    expect(submitted.job.namespaceId).toBe(7);
    const row = await sql<{ namespace_id: string | null }>`
      select namespace_id from jobs where id = ${submitted.job.id}
    `.execute(db);
    expect(row.rows[0]).toEqual({ namespace_id: "7" });
  });

  it("lets two concurrent workers claim different jobs", async () => {
    await queue.submit({ queue: "parse", jobType: "parse.document", idempotencyKey: "a" });
    await queue.submit({ queue: "parse", jobType: "parse.document", idempotencyKey: "b" });

    const [first, second] = await Promise.all([
      queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 }),
      queue.claim({ queues: ["parse"], workerId: "w2", limit: 1 }),
    ]);

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]!.id).not.toBe(second[0]!.id);
    expect(await queue.claim({ queues: ["parse"], workerId: "w3", limit: 1 })).toHaveLength(0);
  });

  it("recovers a job whose worker lease expired", async () => {
    const submitted = await queue.submit({ queue: "parse", jobType: "parse.document" });
    const [claimed] = await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 });
    expect(claimed!.id).toBe(submitted.job.id);

    await sql`
      update jobs set lease_expires_at = now() - interval '1 second' where id = ${submitted.job.id}
    `.execute(db);

    const [recovered] = await queue.claim({ queues: ["parse"], workerId: "w2", limit: 1 });
    expect(recovered!.id).toBe(submitted.job.id);
    expect(recovered!.attempts).toBe(2);
    expect(recovered!.lockedBy).toBe("w2");
  });

  it("honours a per-claim lease override and clamps it", async () => {
    await queue.submit({ queue: "parse", jobType: "parse.document" });
    const [claimed] = await queue.claim({
      queues: ["parse"],
      workerId: "w1",
      limit: 1,
      leaseMs: 30 * 60 * 1000,
    });
    const remaining = claimed!.leaseExpiresAt!.getTime() - Date.now();
    expect(remaining).toBeGreaterThan(25 * 60 * 1000);

    await sql`update jobs set status = 'pending', lease_expires_at = null where id = ${claimed!.id}`.execute(db);
    const [clamped] = await queue.claim({
      queues: ["parse"],
      workerId: "w1",
      limit: 1,
      leaseMs: 10 * 60 * 60 * 1000,
    });
    expect(clamped!.leaseExpiresAt!.getTime() - Date.now()).toBeLessThanOrEqual(
      2 * 60 * 60 * 1000 + 1000,
    );
  });

  it("backs off retries and dead-letters above max attempts", async () => {
    const backoff = await queue.submit({ queue: "parse", jobType: "parse.document", maxAttempts: 3 });
    await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 });
    await queue.retry(backoff.job.id, "transient", 5_000, "w1");

    expect(await statusOf(backoff.job.id)).toBe("retrying");
    expect(await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 })).toHaveLength(0);

    const doomed = await queue.submit({ queue: "parse", jobType: "parse.document", maxAttempts: 1 });
    await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 });
    await queue.retry(doomed.job.id, "boom", 0, "w1");

    expect(await statusOf(doomed.job.id)).toBe("dead_letter");
    const dead = await queue.deadLetters({ queue: "parse", limit: 10 });
    expect(dead.map((job) => job.id)).toContain(doomed.job.id);
  });

  it("does not claim a canceled job", async () => {
    const submitted = await queue.submit({ queue: "parse", jobType: "parse.document" });
    await queue.cancel(submitted.job.id);

    expect(await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 })).toHaveLength(0);
    expect(await statusOf(submitted.job.id)).toBe("canceled");
  });

  it("cancels a running job and ignores the worker's late settlement", async () => {
    const submitted = await queue.submit({ queue: "parse", jobType: "parse.document" });
    await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 });

    await queue.cancel(submitted.job.id);
    await queue.succeed(submitted.job.id, "w1");
    await queue.retry(submitted.job.id, "late", 0, "w1");

    expect(await statusOf(submitted.job.id)).toBe("canceled");
  });

  it("finishes a canceled job whose worker lease expired", async () => {
    const submitted = await queue.submit({ queue: "parse", jobType: "parse.document" });
    await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 });
    await sql`
      update jobs set cancel_requested = true, lease_expires_at = now() - interval '1 second'
      where id = ${submitted.job.id}
    `.execute(db);

    expect(await queue.claim({ queues: ["parse"], workerId: "w2", limit: 1 })).toHaveLength(0);
    expect(await statusOf(submitted.job.id)).toBe("canceled");
  });

  it("does not let a worker that lost its lease settle the job", async () => {
    const submitted = await queue.submit({ queue: "parse", jobType: "parse.document" });
    await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 });
    await sql`
      update jobs set lease_expires_at = now() - interval '1 second' where id = ${submitted.job.id}
    `.execute(db);
    await queue.claim({ queues: ["parse"], workerId: "w2", limit: 1 });

    await queue.succeed(submitted.job.id, "w1");
    expect(await statusOf(submitted.job.id)).toBe("running");

    await queue.succeed(submitted.job.id, "w2");
    expect(await statusOf(submitted.job.id)).toBe("succeeded");
  });

  it("marks a succeeded job finished", async () => {
    const submitted = await queue.submit({ queue: "parse", jobType: "parse.document" });
    await queue.claim({ queues: ["parse"], workerId: "w1", limit: 1 });
    await queue.succeed(submitted.job.id, "w1");

    expect(await statusOf(submitted.job.id)).toBe("succeeded");
    const finished = await sql<{ finished_at: Date | null }>`
      select finished_at from jobs where id = ${submitted.job.id}
    `.execute(db);
    expect(finished.rows[0]!.finished_at).not.toBeNull();
  });

  it("runs the handler and marks the job succeeded", async () => {
    const seen: string[] = [];
    const submitted = await queue.submit({ queue: "parse", jobType: "test.ok", payload: { a: 1 } });
    const jobs = runtime({
      "test.ok": async (job: Job) => {
        seen.push(job.jobType);
        expect(job.payload).toEqual({ a: 1 });
      },
    });

    expect(await jobs.runOnce()).toBe(1);
    expect(seen).toEqual(["test.ok"]);
    expect(await statusOf(submitted.job.id)).toBe("succeeded");
  });

  it("retries a failing handler until it dead-letters", async () => {
    const submitted = await queue.submit({
      queue: "parse",
      jobType: "test.fail",
      maxAttempts: 2,
    });
    const jobs = runtime({
      "test.fail": async () => {
        throw new Error("boom");
      },
    });

    await jobs.runOnce();
    expect(await statusOf(submitted.job.id)).toBe("retrying");

    await jobs.runOnce();
    expect(await statusOf(submitted.job.id)).toBe("dead_letter");
  });

  it("fails without retrying a handler whose external result is unknown", async () => {
    const submitted = await queue.submit({
      queue: "parse",
      jobType: "test.unknown",
      maxAttempts: 5,
    });
    const jobs = runtime({
      "test.unknown": async () => {
        throw new ExternalOperationUnknownError("provider timeout");
      },
    });

    await jobs.runOnce();
    expect(await statusOf(submitted.job.id)).toBe("failed");
    expect(await queue.claim({ queues: ["parse"], workerId: "w2", limit: 1 })).toHaveLength(0);
  });
});
