import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppError, createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import {
  DatabaseConnectionService,
  type ConnectionValues,
} from "../src/application/connection-service.js";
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

  let failTest = false;
  const fingerprintFailsFor = new Set<string>();
  const schemaTableCalls: { config: unknown; opts: { search?: string; offset?: number } }[] = [];
  const describeCalls: { config: unknown; table: string }[] = [];
  const readRowCalls: { config: unknown; table: string; offset: number; limit: number }[] = [];

  const connector: DatabaseConnector = {
    async testConnection(config) {
      const value = (config ?? {}) as { dsn_ref?: string };
      if (failTest || value.dsn_ref === "SOURCE_BROKEN") {
        throw new AppError("connection_failed", 400, "connection_failed");
      }
      return {
        version: "PostgreSQL 16",
        tableCount: 2,
        tablesTruncated: false,
        elapsedMs: 5,
      };
    },
    async targetFingerprint(config) {
      const value = (config ?? {}) as { dsn_ref?: string; schema?: string };
      if (fingerprintFailsFor.has(`${value.dsn_ref ?? ""}|${value.schema ?? ""}`)) {
        throw new AppError("connection_failed", 400, "connection_failed");
      }
      return `${value.dsn_ref ?? ""}|${value.schema ?? ""}`;
    },
    async suggestName(config) {
      const value = (config ?? {}) as { dsn_ref?: string };
      return `${String(value.dsn_ref ?? "db").toLowerCase()}-suggested`;
    },
    async listSchemaTables(config, opts = {}) {
      schemaTableCalls.push({ config, opts });
      return {
        items: [{ name: "items" }, { name: "orders" }],
        truncated: false,
        offset: opts.offset ?? 0,
      };
    },
    async describeTable(config, table) {
      describeCalls.push({ config, table });
      return [{ name: "id", dataType: "integer", nullable: false, primaryKey: true }];
    },
    async readRows(config, table, offset, limit) {
      readRowCalls.push({ config, table, offset, limit });
      return { columns: ["id"], rows: [["1"], [null]] };
    },
    async queryReadonly() {
      return {
        columns: ["id"],
        rows: [["1"]],
        truncated: false,
        rowCount: 1,
        elapsedMs: 1,
      };
    },
    async execute() {
      return {
        columns: [],
        rows: [],
        truncated: false,
        rowCount: 0,
        elapsedMs: 1,
        affected: 1,
      };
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

  beforeEach(() => {
    failTest = false;
    fingerprintFailsFor.clear();
    schemaTableCalls.length = 0;
    describeCalls.length = 0;
    readRowCalls.length = 0;
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  const baseValues = (): ConnectionValues => ({
    name: `orders-${pid()}`,
    driver: "postgres",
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
    expect(created.lastTestOk).toBe(true);
    expect(created.lastTestedAt).toBeInstanceOf(Date);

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
    expect(updated.publicId).not.toBe(created.publicId);
    expect(updated.allowedTables).toEqual([
      { name: "items", primaryKey: "id", columns: ["id", "qty"], where: "qty > 0" },
    ]);
    await expect(service.getByPublicId(orgId, nsA, created.publicId)).rejects.toMatchObject({
      status: 404,
      code: "database_connection_not_found",
    });

    await service.softDelete(orgId, nsA, updated.publicId);
    await expect(service.getByPublicId(orgId, nsA, updated.publicId)).rejects.toMatchObject({
      status: 404,
      code: "database_connection_not_found",
    });
    expect((await service.list(orgId, nsA)).map((item) => item.id)).not.toContain(created.id);
    expect((await service.list(orgId, nsA)).map((item) => item.id)).not.toContain(updated.id);
  });

  it("suggests a name for blank names and defaults schemas per driver", async () => {
    const suggested = await create({ name: "" });
    expect(suggested.name).toBe("source_orders_dsn-suggested");

    const mysqlDefault = await create({
      name: `mysql-${pid()}`,
      driver: "mysql",
      schemaName: "",
    });
    expect(mysqlDefault.schemaName).toBe("");

    const clickhouseDefault = await create({
      name: `clickhouse-${pid()}`,
      driver: "clickhouse",
      schemaName: "",
    });
    expect(clickhouseDefault.schemaName).toBe("");

    const sqliteDefault = await create({
      name: `sqlite-${pid()}`,
      driver: "sqlite",
      schemaName: "",
    });
    expect(sqliteDefault.schemaName).toBe("main");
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

  it("rejects non-SOURCE refs, bad schemas and malformed table specs; allows empty tables", async () => {
    const emptyTables = await create({ allowedTables: [] });
    expect(emptyTables.allowedTables).toEqual([]);

    await expect(create({ dsnRef: "DATABASE_URL" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_argument",
      message: "dsn_ref_must_start_with_SOURCE_",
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

  it("does not insertFailed creates and reports only stable test codes", async () => {
    const before = await service.list(orgId, nsA);
    await expect(
      create({ name: `broken-${pid()}`, dsnRef: "SOURCE_BROKEN" }),
    ).rejects.toMatchObject({
      status: 400,
      code: "connection_failed",
      message: "connection_failed",
    });
    expect((await service.list(orgId, nsA)).map((item) => item.id)).toEqual(
      before.map((item) => item.id),
    );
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

  it("rotates identity only when the target fingerprint changes", async () => {
    const created = await create({ name: `rotate-${pid()}` });
    const renamed = await service.update({
      orgId,
      namespaceId: nsA,
      publicId: created.publicId,
      values: { name: `renamed-${pid()}` },
    });
    expect(renamed.id).toBe(created.id);
    expect(renamed.publicId).toBe(created.publicId);

    failTest = true;
    await expect(
      service.update({
        orgId,
        namespaceId: nsA,
        publicId: created.publicId,
        values: { schemaName: "app" },
      }),
    ).rejects.toMatchObject({ code: "connection_failed" });
    const unchanged = await service.getByPublicId(orgId, nsA, created.publicId);
    expect(unchanged.schemaName).toBe("public");
    failTest = false;

    fingerprintFailsFor.add("SOURCE_ORDERS_DSN|public");
    const rotated = await service.update({
      orgId,
      namespaceId: nsA,
      publicId: created.publicId,
      values: { schemaName: "app", allowedTables: [] },
    });
    expect(rotated.publicId).not.toBe(created.publicId);
    expect(rotated.schemaName).toBe("app");
    expect(rotated.allowedTables).toEqual([]);
    expect(rotated.lastTestOk).toBe(true);
    expect(rotated.lastTestedAt).toBeInstanceOf(Date);

    const oldRow = await sql<{ status: string }>`
      select status from database_connections where id = ${created.id}
    `.execute(db);
    expect(oldRow.rows[0]?.status).toBe("deleted");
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

  it("reports and persists test results without leaking driver details", async () => {
    const good = await create({ dsnRef: "SOURCE_GOOD_DSN" });
    expect(await service.test(orgId, nsA, good.publicId)).toEqual({
      connectionStatus: "valid",
      failureReason: "",
      version: "PostgreSQL 16",
      tableCount: 2,
      tablesTruncated: false,
      elapsedMs: 5,
    });
    const tested = await repository.findByPublicId(orgId, nsA, good.publicId);
    expect(tested?.lastTestOk).toBe(true);
    expect(tested?.lastTestedAt).toBeInstanceOf(Date);

    failTest = true;
    expect(await service.test(orgId, nsA, good.publicId)).toMatchObject({
      connectionStatus: "invalid",
      failureReason: "connection_failed",
      version: "",
      tableCount: 0,
      tablesTruncated: false,
    });
    const failed = await repository.findByPublicId(orgId, nsA, good.publicId);
    expect(failed?.lastTestOk).toBe(false);
    expect(failed?.lastTestedAt).toBeInstanceOf(Date);
  });

  it("tests drafts without persisting", async () => {
    const before = await service.list(orgId, nsA);
    const draft = await service.testDraft({
      values: { ...baseValues(), name: "", allowedTables: [] },
    });
    expect(draft).toEqual({
      connectionStatus: "valid",
      failureReason: "",
      version: "PostgreSQL 16",
      tableCount: 2,
      tablesTruncated: false,
      elapsedMs: 5,
    });
    expect((await service.list(orgId, nsA)).map((item) => item.publicId)).toEqual(
      before.map((item) => item.publicId),
    );

    const broken = await service.testDraft({
      values: { ...baseValues(), dsnRef: "SOURCE_BROKEN" },
    });
    expect(broken).toMatchObject({
      connectionStatus: "invalid",
      failureReason: "connection_failed",
      version: "",
      tableCount: 0,
      tablesTruncated: false,
    });
    await expect(
      service.testDraft({ values: { ...baseValues(), dsnRef: "DATABASE_URL" } }),
    ).rejects.toMatchObject({ message: "dsn_ref_must_start_with_SOURCE_" });
  });

  it("browses real schema metadata and applies empty or configured whitelists", async () => {
    const open = await create({ allowedTables: [] });
    const page = await service.listSchemaTables(orgId, nsA, open.publicId, {
      search: "or",
      offset: 1,
    });
    expect(page).toEqual({ items: [{ name: "items" }, { name: "orders" }], truncated: false, offset: 1 });
    expect(schemaTableCalls.at(-1)).toEqual({
      config: {
        dsn_ref: "SOURCE_ORDERS_DSN",
        schema: "public",
        tables: [],
      },
      opts: { search: "or", offset: 1 },
    });

    const columns = await service.describeTable(orgId, nsA, open.publicId, "orders");
    expect(columns).toEqual([
      { name: "id", dataType: "integer", nullable: false, primaryKey: true },
    ]);
    expect(describeCalls.at(-1)?.table).toBe("orders");

    const rows = await service.readRows(orgId, nsA, open.publicId, "orders", 0, 10);
    expect(rows).toEqual({ columns: ["id"], rows: [["1"], [null]] });
    expect(readRowCalls.at(-1)).toEqual({
      config: {
        dsn_ref: "SOURCE_ORDERS_DSN",
        schema: "public",
        tables: [],
      },
      table: "orders",
      offset: 0,
      limit: 10,
    });

    const restricted = await create({});
    await expect(
      service.describeTable(orgId, nsA, restricted.publicId, "items"),
    ).rejects.toMatchObject({ code: "table_not_allowed" });
    await expect(
      service.readRows(orgId, nsA, restricted.publicId, "items", 0, 10),
    ).rejects.toMatchObject({ code: "table_not_allowed" });
  });
});
