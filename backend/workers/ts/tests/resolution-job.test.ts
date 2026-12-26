import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db, type Job } from "@corekg/framework";
import { RESOLVE_JOB_TYPE } from "@corekg/semantic";
import { createWorkerComponents, type WorkerComponents } from "../src/handlers.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `worker_resolve_test_${randomBytes(4).toString("hex")}`;
const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Permanent failures (missing graph) must not burn the job's retry budget. */
describe.skipIf(url === undefined)("worker resolution job", () => {
  let db: Db;
  let components: WorkerComponents;
  let orgId: number;
  let namespaceId: number;

  beforeAll(async () => {
    const admin = createDb(url!);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url!);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(import.meta.dirname, "../../../../database/migrations"));
    components = createWorkerComponents(db, {});
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${id()}, ${`org ${id()}`}) returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${id()}, ${orgId}, ${id()}) returning id
    `.execute(db);
    namespaceId = Number(ns.rows[0]!.id);
  });

  afterAll(async () => {
    if (components !== undefined) await components.close();
    if (db !== undefined) await destroyDb(db);
    if (url === undefined) return;
    const admin = createDb(url);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("treats a missing graph as a permanent no-op, not a retryable error", async () => {
    const handler = components.handlers[RESOLVE_JOB_TYPE]!;
    const job = { orgId, namespaceId, payload: { graphId: 999_999, entityId: 0 } } as Job;
    await expect(handler(job)).resolves.toBeUndefined();
  });

  it("rejects malformed payloads so the queue can retry them", async () => {
    const handler = components.handlers[RESOLVE_JOB_TYPE]!;
    const job = { orgId, namespaceId, payload: {} } as Job;
    await expect(handler(job)).rejects.toThrow("graph_id_and_entity_id_required");
  });
});
