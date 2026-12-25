import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `dbcap_schema_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("database capability schema", () => {
  let db: Db;
  let orgId: number;
  let namespaceId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values ('org1', 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values ('ns1', ${orgId}, 'Alpha') returning id
    `.execute(db);
    namespaceId = Number(ns.rows[0]!.id);
  });

  afterAll(async () => {
    if (db !== undefined) await destroyDb(db);
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("creates capability tables and indexes", async () => {
    const tables = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = ${schema}
        and table_name in (
          'database_connection_authorizations', 'database_connection_grants',
          'database_query_requests', 'database_query_records', 'database_saved_queries'
        )
      order by table_name
    `.execute(db);
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "database_connection_authorizations",
      "database_connection_grants",
      "database_query_records",
      "database_query_requests",
      "database_saved_queries",
    ]);

    const indexes = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where schemaname = ${schema}
        and indexname in (
          'uk_database_connection_grants_public_id',
          'uk_database_connection_grants_default',
          'uk_database_connection_grants_override',
          'idx_database_connection_grants_namespace_status',
          'uk_database_query_requests_public_id',
          'uk_database_query_requests_active_key',
          'idx_database_query_requests_namespace_status',
          'uk_database_query_records_public_id',
          'idx_database_query_records_namespace_status',
          'uk_database_saved_queries_public_id',
          'uk_database_saved_queries_connection_sql',
          'idx_database_saved_queries_namespace_status'
        )
      order by indexname
    `.execute(db);
    expect(indexes.rows).toHaveLength(12);
  });

  it("adds last_test columns and allows only the four read-only drivers", async () => {
    const columns = await sql<{ column_name: string }>`
      select column_name from information_schema.columns
      where table_schema = ${schema} and table_name = 'database_connections'
        and column_name in ('last_test_ok', 'last_tested_at')
      order by column_name
    `.execute(db);
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "last_test_ok",
      "last_tested_at",
    ]);

    const insert = (driver: string) => sql`
      insert into database_connections
        (public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name)
      values (${`c_${randomBytes(5).toString("hex")}`}, ${orgId}, ${namespaceId},
        ${`conn-${randomBytes(4).toString("hex")}`}, ${driver}, 'SOURCE_TEST', 'main')
    `.execute(db);

    await expect(insert("postgres")).resolves.toBeDefined();
    await expect(insert("clickhouse")).resolves.toBeDefined();
    await expect(insert("sqlite")).rejects.toThrow(/ck_database_connections_driver/);
    await expect(insert("oracle")).rejects.toThrow(/ck_database_connections_driver/);
  });

  it("creates the connection authorization table with unique key, indexes and status check", async () => {
    const columns = await sql<{ column_name: string }>`
      select column_name from information_schema.columns
      where table_schema = ${schema} and table_name = 'database_connection_authorizations'
      order by column_name
    `.execute(db);
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "connection_id",
      "created_at",
      "created_by",
      "id",
      "namespace_id",
      "org_id",
      "public_id",
      "status",
      "updated_at",
    ]);

    const indexes = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where schemaname = ${schema}
        and tablename = 'database_connection_authorizations'
      order by indexname
    `.execute(db);
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      "database_connection_authorizations_pkey",
      "idx_database_connection_authorizations_connection_status",
      "idx_database_connection_authorizations_namespace_status",
      "uk_database_connection_authorizations_connection_namespace",
      "uk_database_connection_authorizations_public_id",
    ]);

    const connection = await sql<{ id: string }>`
      insert into database_connections
        (public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name)
      values (${`auth_${randomBytes(5).toString("hex")}`}, ${orgId}, ${namespaceId},
        ${`auth-${randomBytes(4).toString("hex")}`}, 'postgres', 'SOURCE_TEST', 'main')
      returning id
    `.execute(db);
    const connectionId = Number(connection.rows[0]!.id);
    const insertAuthorization = (status: string) => sql`
      insert into database_connection_authorizations
        (public_id, org_id, namespace_id, connection_id, status)
      values (${randomBytes(6).toString("hex")}, ${orgId}, ${namespaceId}, ${connectionId}, ${status})
    `.execute(db);
    await expect(insertAuthorization("pending")).rejects.toThrow(
      /ck_database_connection_authorizations_status/,
    );
    await expect(insertAuthorization("active")).resolves.toBeDefined();
    await expect(insertAuthorization("disabled")).rejects.toThrow(
      /uk_database_connection_authorizations_connection_namespace/,
    );
  });
});

describe.skipIf(!url)("database connection authorization backfill", () => {
  const backfillSchema = `dbcap_backfill_${randomBytes(4).toString("hex")}`;
  const migrationsDir = join(repoRoot, "database/migrations");
  let db: Db;
  let tempDir: string;
  let ownerNamespaceId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(backfillSchema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${backfillSchema}`);
    db = createDb(scoped.toString());

    tempDir = await mkdtemp(join(tmpdir(), "dbcap-mig-"));
    for (const file of await readdir(migrationsDir)) {
      if (file < "v3.5_0007") {
        await copyFile(join(migrationsDir, file), join(tempDir, file));
      }
    }
    await runMigrations(db, tempDir);

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values ('orgB', 'Acme') returning id
    `.execute(db);
    const orgId = Number(org.rows[0]!.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values ('nsB', ${orgId}, 'Alpha') returning id
    `.execute(db);
    ownerNamespaceId = Number(ns.rows[0]!.id);
    await sql`
      insert into database_connections
        (public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name, status, created_by)
      values ('connAlive', ${orgId}, ${ownerNamespaceId}, 'alive', 'postgres', 'SOURCE_A', 'public', 'active', 9),
             ('connGone', ${orgId}, ${ownerNamespaceId}, 'gone', 'postgres', 'SOURCE_B', 'public', 'deleted', 9)
    `.execute(db);

    await runMigrations(db, migrationsDir);
  });

  afterAll(async () => {
    if (db !== undefined) await destroyDb(db);
    await rm(tempDir, { recursive: true, force: true });
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(backfillSchema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("backfills owner namespace active authorization for non-deleted connections", async () => {
    const rows = await sql<{
      public_id: string;
      namespace_id: string;
      connection_id: string;
      status: string;
      created_by: string;
    }>`
      select a.public_id, a.namespace_id, a.connection_id, a.status, a.created_by
      from database_connection_authorizations a
      join database_connections c on c.id = a.connection_id
      where c.public_id in ('connAlive', 'connGone')
    `.execute(db);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      status: "active",
      created_by: "9",
    });
    expect(rows.rows[0]!.public_id).not.toBe("");
    expect(Number(rows.rows[0]!.namespace_id)).toBe(ownerNamespaceId);
    expect(rows.rows[0]!.created_by).toBe("9");
  });
});
