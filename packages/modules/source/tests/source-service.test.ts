import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { createSourceConnectors } from "@corekg/integrations";
import { SourceService } from "../src/application/source-service.js";
import {
  SOURCE_REF_PATTERN,
  configSecretError,
  isAllowedSourceRef,
} from "../src/domain/source.js";
import { PostgresSourceRepository } from "../src/infrastructure/postgres-source.repository.js";
import type { SyncJobQueue } from "../src/application/ports.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `source_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe("source secret ref helpers", () => {
  it("re-exports the framework secret-ref helpers", () => {
    expect(SOURCE_REF_PATTERN.test("SOURCE_API_KEY")).toBe(true);
    expect(isAllowedSourceRef("SOURCE_API_KEY")).toBe(true);
    expect(isAllowedSourceRef("MODEL_KEY")).toBe(false);
    expect(configSecretError({ password: "x" })).toBe("password_must_use_a_SOURCE_ref");
  });
});

describe.skipIf(!url)("source service", () => {
  let db: Db;
  let repository: PostgresSourceRepository;
  let service: SourceService;
  let orgId: number;
  let namespaceId: number;
  const submitted: unknown[] = [];

  const jobs: SyncJobQueue = {
    async submit(input) {
      submitted.push(input);
      return { created: true, job: { id: submitted.length } };
    },
  };

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team') returning id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);

    repository = new PostgresSourceRepository(db);
    service = new SourceService({
      db,
      repository,
      connectors: createSourceConnectors(),
      jobs,
    });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  const create = (values: Partial<Parameters<SourceService["create"]>[0]["values"]> = {}) =>
    service.create({
      orgId,
      userId: 1,
      namespaceId,
      values: {
        namespaceId,
        sourceType: "manual",
        name: `manual-${pid()}`,
        config: { content: "hello" },
        ...values,
      },
    });

  it("creates, lists, updates and soft-deletes a source", async () => {
    const created = await create({ name: "Handbook" });
    expect(created.publicId).not.toBe("");
    expect(created.status).toBe("active");
    expect((await service.list(namespaceId)).map((item) => item.id)).toContain(created.id);

    const updated = await service.update(orgId, created.publicId, {
      name: "Handbook v2",
      config: { content: "new body" },
    });
    expect(updated.name).toBe("Handbook v2");

    await service.softDelete(orgId, created.publicId);
    await expect(service.get(orgId, created.publicId)).rejects.toMatchObject({ status: 404 });
    expect((await service.list(namespaceId)).map((item) => item.id)).not.toContain(created.id);
  });

  it("rejects literal secrets and refs outside SOURCE_*", async () => {
    await expect(create({ config: { password: "hunter2" } })).rejects.toMatchObject({
      status: 400,
      message: "password_must_use_a_SOURCE_ref",
    });
    await expect(create({ config: { token_ref: "MODEL_KEY" } })).rejects.toMatchObject({
      status: 400,
      message: "token_ref_must_start_with_SOURCE_",
    });
  });

  it("rejects a config the connector refuses", async () => {
    await expect(create({ config: {} })).rejects.toMatchObject({ status: 400 });
    await expect(create({ sourceType: "unknown" })).rejects.toMatchObject({
      status: 400,
      message: "invalid_source_type",
    });
  });

  it("requires a cron expression for scheduled sync", async () => {
    await expect(create({ syncMode: "schedule" })).rejects.toMatchObject({
      message: "schedule_cron_required",
    });
    const scheduled = await create({ syncMode: "schedule", scheduleCron: "0 3 * * *" });
    expect(scheduled.syncMode).toBe("schedule");
  });

  it("submits one sync job and refuses a second running record", async () => {
    const source = await create({ name: `sync-${pid()}` });
    const { record, jobId } = await service.sync(orgId, source.publicId);
    expect(record.result).toBe("running");
    expect(jobId).toBeGreaterThan(0);
    expect(submitted.at(-1)).toMatchObject({
      queue: "source_sync",
      jobType: "source.sync",
      idempotencyKey: `source_sync:${record.id}`,
    });
    await expect(service.sync(orgId, source.publicId)).rejects.toMatchObject({
      status: 409,
      message: "sync_running",
    });
  });

  it("refuses to sync a file source", async () => {
    const source = await create({ sourceType: "file", config: {} });
    await expect(service.sync(orgId, source.publicId)).rejects.toMatchObject({
      status: 400,
      message: "file_sources_have_nothing_to_sync",
    });
  });

  it("scopes lookups by org", async () => {
    const source = await create({ name: `scoped-${pid()}` });
    await expect(service.get(orgId + 1, source.publicId)).rejects.toMatchObject({ status: 404 });
  });
});

