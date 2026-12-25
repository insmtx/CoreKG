import { randomBytes } from "node:crypto";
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
          'database_connection_grants', 'database_query_requests',
          'database_query_records', 'database_saved_queries'
        )
      order by table_name
    `.execute(db);
    expect(tables.rows.map((row) => row.table_name)).toEqual([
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
});
