import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError, createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { DatabaseConnectionService } from "../src/application/connection-service.js";
import type { DatabaseConnector } from "../src/application/connection-ports.js";
import { PostgresDatabaseConnectionRepository } from "../src/infrastructure/postgres-connection.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `dbconn_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("database connections", () => {
  let db: Db;
  let repository: PostgresDatabaseConnectionRepository;
  let service: DatabaseConnectionService;
  let orgId: number;
  let nsA: number;
  let nsB: number;

  const connector: DatabaseConnector = {
    async testConnection(config) {
      const value = (config ?? {}) as { dsn_ref?: string };
      if (value.dsn_ref === "SOURCE_BROKEN") {
        throw new AppError("connection_failed", 400, "connection_failed");
      }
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
    const a = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${pid()}, ${orgId}, 'Alpha') returning id
    `.execute(db);
    nsA = Number(a.rows[0]!.id);
    const b = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${pid()}, ${orgId}, 'Beta') returning id
    `.execute(db);
    nsB = Number(b.rows[0]!.id);

    repository = new PostgresDatabaseConnectionRepository(db);
    service = new DatabaseConnectionService({ db, repository, connector });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  const baseValues = () => ({
    name: `orders-${pid()}`,
    driver: "postgres" as const,
    dsnRef: "SOURCE_ORDERS_DSN",
    schemaName: "public",
    allowedTables: [{ name: "orders", primaryKey: "id", columns: ["id", "amount"] }],
  });

  const create = (over: Partial<ReturnType<typeof baseValues>> = {}) =>
    service.create({
      orgId,
      namespaceId: nsA,
      actorId: 1,
      values: { ...baseValues(), ...over },
    });

  it("creates, lists, gets, updates and soft-deletes a connection", async () => {
    const created = await create({ name: "  Padded  " });
    expect(created.name).toBe("Padded");
    expect(created.status).toBe("active");
    expect(created.publicId).not.toBe("");

    expect((await service.list(orgId, nsA)).map((item) => item.id)).toContain(created.id);
    const got = await service.getByPublicId(orgId, nsA, created.publicId);
    expect(got.id).toBe(created.id);

    const updated = await service.update({
      orgId,
      namespaceId: nsA,
      publicId: created.publicId,
      values: {
        schemaName: "app",
        allowedTables: [{ name: "items", primaryKey: "id", columns: ["id", "qty"], where: "qty > 0" }],
      },
    });
    expect(updated.schemaName).toBe("app");
    expect(updated.allowedTables).toEqual([
      { name: "items", primaryKey: "id", columns: ["id", "qty"], where: "qty > 0" },
    ]);

    await service.softDelete(orgId, nsA, created.publicId);
    await expect(service.getByPublicId(orgId, nsA, created.publicId)).rejects.toMatchObject({
      status: 404,
      code: "database_connection_not_found",
    });
    expect((await service.list(orgId, nsA)).map((item) => item.id)).not.toContain(created.id);
  });

  it("keeps namespaces and orgs apart", async () => {
    const created = await create();
    expect((await service.list(orgId, nsB)).map((item) => item.id)).not.toContain(created.id);
    await expect(service.getByPublicId(orgId, nsB, created.publicId)).rejects.toMatchObject({
      status: 404,
      code: "database_connection_not_found",
    });
    await expect(service.getByPublicId(orgId + 1, nsA, created.publicId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      service.update({ orgId, namespaceId: nsB, publicId: created.publicId, values: { name: "x" } }),
    ).rejects.toMatchObject({ status: 404 });

    const sameName = await service.create({
      orgId,
      namespaceId: nsB,
      actorId: 1,
      values: { ...baseValues(), name: created.name },
    });
    expect(sameName.namespaceId).toBe(nsB);
  });

  it("rejects non-SOURCE refs and malformed table specs", async () => {
    await expect(create({ dsnRef: "DATABASE_URL" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_argument",
      message: "dsn_ref_must_start_with_SOURCE_",
    });
    await expect(create({ allowedTables: [] })).rejects.toMatchObject({
      status: 400,
      message: "tables_required",
    });
    await expect(
      create({ allowedTables: [{ name: "t", primaryKey: "pk", columns: ["id"] }] }),
    ).rejects.toMatchObject({
      status: 400,
      message: "table_0_primary_key_must_be_listed",
    });
    await expect(create({ schemaName: "pub lic" })).rejects.toMatchObject({
      status: 400,
      message: "schema_must_be_an_identifier",
    });
  });

  it("refuses duplicate names in one namespace case-insensitively", async () => {
    const first = await create({ name: "Unique" });
    await expect(create({ name: "unique" })).rejects.toMatchObject({
      status: 409,
      code: "database_connection_name_conflict",
    });
    await service.softDelete(orgId, nsA, first.publicId);
    await create({ name: "Unique" });
  });

  it("resolves only active connections in the same namespace", async () => {
    const created = await create();
    await expect(
      service.resolveForSource({ orgId, namespaceId: nsA, publicId: created.publicId }),
    ).resolves.toEqual({
      dsnRef: "SOURCE_ORDERS_DSN",
      schema: "public",
      tables: [{ name: "orders", primaryKey: "id", columns: ["id", "amount"] }],
    });
    expect(
      await service.resolveForSource({ orgId, namespaceId: nsB, publicId: created.publicId }),
    ).toBeUndefined();

    await repository.update(orgId, nsA, created.id, { status: "disabled" });
    expect(
      await service.resolveForSource({ orgId, namespaceId: nsA, publicId: created.publicId }),
    ).toBeUndefined();

    await repository.update(orgId, nsA, created.id, { status: "active" });
    await service.softDelete(orgId, nsA, created.publicId);
    expect(
      await service.resolveForSource({ orgId, namespaceId: nsA, publicId: created.publicId }),
    ).toBeUndefined();
  });

  it("reports test results without leaking driver details", async () => {
    const good = await create({ dsnRef: "SOURCE_GOOD_DSN" });
    const bad = await create({ name: `bad-${pid()}`, dsnRef: "SOURCE_BROKEN" });
    expect(await service.test(orgId, nsA, good.publicId)).toEqual({
      connectionStatus: "valid",
      failureReason: "",
    });
    expect(await service.test(orgId, nsA, bad.publicId)).toEqual({
      connectionStatus: "invalid",
      failureReason: "connection_failed",
    });
  });
});
