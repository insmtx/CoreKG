import { randomBytes } from "node:crypto";
import { Pool as PgPool } from "pg";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeDatabaseConnectionPools,
  databaseSourceConnector,
  databaseConfigOf,
  DEFAULT_READONLY_LIMITS,
} from "../src/source-connectors/index.js";

const pgUrl = process.env.TEST_DATABASE_URL;
const mysqlUrl = process.env.TEST_SOURCE_MYSQL_URL;
const suffix = randomBytes(4).toString("hex");
const pgTable = `source_conn_test_${suffix}`;
const pgBigTable = `source_conn_big_${suffix}`;
const pgBigView = `${pgBigTable}_view`;
const mysqlTable = `source_conn_test_${suffix}`;
const mysqlBigTable = `source_conn_big_${suffix}`;
const mysqlBigView = `${mysqlBigTable}_view`;

const pgConfig = {
  dsn_ref: "SOURCE_TEST_DATABASE",
  schema: "public",
  tables: [{ name: pgTable, primary_key: "id", columns: ["id", "name"] }],
  batch_size: 2,
};

describe.skipIf(!pgUrl)("database connector (postgres)", () => {
  let pool: PgPool;

  beforeAll(async () => {
    process.env.SOURCE_TEST_DATABASE = pgUrl as string;
    pool = new PgPool({ connectionString: pgUrl });
    await pool.query(
      `create table public."${pgTable}" (id integer primary key, name text not null)`,
    );
    await pool.query(
      `insert into public."${pgTable}" (id, name) values (1, 'a'), (2, 'b'), (3, 'c')`,
    );
    await pool.query(
      `create table public."${pgBigTable}" (id integer primary key, name text not null)`,
    );
    await pool.query(
      `insert into public."${pgBigTable}" select g, 'name-' || g from generate_series(1, 250) as g`,
    );
    await pool.query(
      `create view public."${pgBigView}" as select id, name from public."${pgBigTable}"`,
    );
  });

  afterAll(async () => {
    await pool.query(`drop view if exists public."${pgBigView}"`);
    await pool.query(`drop table if exists public."${pgTable}"`);
    await pool.query(`drop table if exists public."${pgBigTable}"`);
    await pool.end();
    delete process.env.SOURCE_TEST_DATABASE;
    await closeDatabaseConnectionPools();
  });

  it("pages tables with a keyset cursor and never exposes a write path", async () => {
    databaseSourceConnector.validateConfig(pgConfig);
    const first = await databaseSourceConnector.list({
      sourceId: 1,
      config: pgConfig,
      cursor: {},
      limit: 2,
    });
    expect(first.items.map((item) => item.externalId)).toEqual([
      `${pgTable}:1`,
      `${pgTable}:2`,
    ]);
    expect(first.nextCursor).toEqual({ table: 0, after: "2" });
    expect(first.exhausted).toBe(false);
    const fetched = await databaseSourceConnector.fetch(first.items[0]!);
    expect(JSON.parse(fetched.bytes.toString("utf8"))).toEqual({ id: "1", name: "a" });

    const second = await databaseSourceConnector.list({
      sourceId: 1,
      config: pgConfig,
      cursor: first.nextCursor,
      limit: 2,
    });
    expect(second.items).toHaveLength(1);
    expect(second.exhausted).toBe(true);
  });

  it("browses allowed tables only, capped at 200 rows", async () => {
    await expect(databaseSourceConnector.readRows(pgConfig, pgTable, 1, 2)).resolves.toEqual({
      columns: ["id", "name"],
      rows: [
        ["2", "b"],
        ["3", "c"],
      ],
    });
    await expect(databaseSourceConnector.readRows(pgConfig, "documents", 0, 10)).rejects.toThrow(
      /table_not_allowed/,
    );
    await expect(databaseSourceConnector.readRows(pgConfig, pgTable, 0, 201)).rejects.toThrow(
      /limit_must_be_1_to_200/,
    );
    expect(() =>
      databaseConfigOf({
        ...pgConfig,
        tables: [{ ...pgConfig.tables[0], where: "1=1; drop table documents" }],
      }),
    ).toThrow(/where_must_be_a_single_condition/);
  });

  it("tests the connection and runs whitelisted readonly queries", async () => {
    await expect(databaseSourceConnector.testConnection(pgConfig)).resolves.toMatchObject({
      tableCount: 1,
      tablesTruncated: false,
      version: expect.any(String),
      elapsedMs: expect.any(Number),
    });
    const result = await databaseSourceConnector.queryReadonly(
      pgConfig,
      `select id, name from ${pgTable} order by id`,
      [],
    );
    expect(result).toEqual({
      columns: ["id", "name"],
      rows: [
        ["1", "a"],
        ["2", "b"],
        ["3", "c"],
      ],
      truncated: false,
      rowCount: 3,
      elapsedMs: expect.any(Number),
    });
    const filtered = await databaseSourceConnector.queryReadonly(
      pgConfig,
      `select name from ${pgTable} where id = $1`,
      [2],
    );
    expect(filtered.rows).toEqual([["b"]]);
    await expect(
      databaseSourceConnector.testConnection({
        ...pgConfig,
        dsn_ref: "SOURCE_TEST_DATABASE",
        schema: "not an identifier",
      }),
    ).rejects.toThrow(/schema_must_be_an_identifier/);
  });

  it("rejects writes, non-whitelisted tables and oversized params", async () => {
    await expect(
      databaseSourceConnector.queryReadonly(pgConfig, `delete from ${pgTable}`, []),
    ).rejects.toThrow(/read_only/);
    await expect(
      databaseSourceConnector.queryReadonly(pgConfig, "select * from documents", []),
    ).rejects.toThrow(/table_not_allowed/);
    const params = Array.from({ length: DEFAULT_READONLY_LIMITS.maxParams + 1 }, (_, i) => i);
    await expect(
      databaseSourceConnector.queryReadonly(
        pgConfig,
        `select id from ${pgTable} where id = $1`,
        params,
      ),
    ).rejects.toThrow(/too_many_parameters/);
  });

  it("syncs keyless views past the readonly row cap in rows and table modes", async () => {
    const viewConfig = {
      dsn_ref: "SOURCE_TEST_DATABASE",
      schema: "public",
      tables: [{ name: pgBigView, columns: ["id", "name"] }],
      batch_size: 50,
    };
    const rowsPage = await databaseSourceConnector.list({
      sourceId: 1,
      config: viewConfig,
      cursor: null,
      limit: 10,
    });
    expect(rowsPage.items).toHaveLength(250);
    expect(rowsPage.nextCursor).toBeNull();
    expect(rowsPage.exhausted).toBe(true);
    const first = rowsPage.items[0]!;
    expect(first.externalId).toMatch(/^[^:]+:[0-9a-f]{64}$/);
    expect(first.revision).toBe(first.externalId.split(":")[1]);
    const tablePage = await databaseSourceConnector.list({
      sourceId: 1,
      config: { ...viewConfig, sync_mode: "table" },
      cursor: null,
      limit: 10,
    });
    const content = tablePage.items[0]?.content ?? "";
    expect(content).toContain("| 250 | name-250 |");
    expect(content).not.toContain("Truncated:");
  });

  it("truncates results at the row limit", async () => {
    const bigConfig = {
      dsn_ref: "SOURCE_TEST_DATABASE",
      schema: "public",
      tables: [{ name: pgBigTable, primary_key: "id", columns: ["id"] }],
    };
    const result = await databaseSourceConnector.queryReadonly(
      bigConfig,
      `select id from ${pgBigTable} order by id`,
      [],
    );
    expect(result.rows).toHaveLength(DEFAULT_READONLY_LIMITS.maxRows);
    expect(result.truncated).toBe(true);
  });
});

describe.skipIf(!mysqlUrl)("database connector (mysql)", () => {
  let pool: mysql.Pool;
  const mysqlConfig = {
    dsn_ref: "SOURCE_TEST_MYSQL",
    schema: mysqlUrl ? new URL(mysqlUrl).pathname.replace("/", "") : "",
    tables: [{ name: mysqlTable, primary_key: "id", columns: ["id", "name"] }],
    batch_size: 10,
  };

  beforeAll(async () => {
    process.env.SOURCE_TEST_MYSQL = mysqlUrl as string;
    pool = mysql.createPool(mysqlUrl as string);
    await pool.query(
      `create table \`${mysqlTable}\` (id int primary key, name varchar(32) not null)`,
    );
    await pool.query(`insert into \`${mysqlTable}\` (id, name) values (1, 'a'), (2, 'b')`);
    await pool.query(
      `create table \`${mysqlBigTable}\` (id int, name varchar(32) not null)`,
    );
    const values = Array.from({ length: 250 }, (_, index) => [index + 1, `name-${index + 1}`]);
    await pool.query(
      `insert into \`${mysqlBigTable}\` (id, name) values ${values.map(() => "(?, ?)").join(",")}`,
      values.flat(),
    );
    await pool.query(
      `create view \`${mysqlBigView}\` as select id, name from \`${mysqlBigTable}\``,
    );
  });

  afterAll(async () => {
    await pool.query(`drop view if exists \`${mysqlBigView}\``);
    await pool.query(`drop table if exists \`${mysqlBigTable}\``);
    await pool.query(`drop table if exists \`${mysqlTable}\``);
    await pool.end();
    delete process.env.SOURCE_TEST_MYSQL;
    await closeDatabaseConnectionPools();
  });

  it("reads mysql rows through a read-only transaction", async () => {
    const page = await databaseSourceConnector.list({
      sourceId: 1,
      config: mysqlConfig,
      cursor: null,
      limit: 10,
    });
    expect(page.items.map((item) => JSON.parse(item.content ?? "{}"))).toEqual([
      { id: "1", name: "a" },
      { id: "2", name: "b" },
    ]);
    expect(page.exhausted).toBe(true);
  });

  it("syncs keyless views past the readonly row cap in rows and table modes", async () => {
    const viewConfig = {
      dsn_ref: "SOURCE_TEST_MYSQL",
      schema: mysqlConfig.schema,
      tables: [{ name: mysqlBigView, columns: ["id", "name"] }],
      batch_size: 50,
    };
    const rowsPage = await databaseSourceConnector.list({
      sourceId: 1,
      config: viewConfig,
      cursor: null,
      limit: 10,
    });
    expect(rowsPage.items).toHaveLength(250);
    expect(rowsPage.nextCursor).toBeNull();
    expect(rowsPage.exhausted).toBe(true);
    const first = rowsPage.items[0]!;
    expect(first.externalId).toMatch(/^[^:]+:[0-9a-f]{64}$/);
    expect(first.revision).toBe(first.externalId.split(":")[1]);
    const tablePage = await databaseSourceConnector.list({
      sourceId: 1,
      config: { ...viewConfig, sync_mode: "table" },
      cursor: null,
      limit: 10,
    });
    const content = tablePage.items[0]?.content ?? "";
    expect(content).toContain("| 250 | name-250 |");
    expect(content).not.toContain("Truncated:");
  });

  it("tests the connection and runs readonly queries with guards", async () => {
    await expect(databaseSourceConnector.testConnection(mysqlConfig)).resolves.toMatchObject({
      tableCount: 1,
      tablesTruncated: false,
      version: expect.any(String),
      elapsedMs: expect.any(Number),
    });
    const result = await databaseSourceConnector.queryReadonly(
      mysqlConfig,
      `select id, name from ${mysqlTable} order by id`,
    );
    expect(result).toEqual({
      columns: ["id", "name"],
      rows: [
        ["1", "a"],
        ["2", "b"],
      ],
      truncated: false,
      rowCount: 2,
      elapsedMs: expect.any(Number),
    });
    await expect(
      databaseSourceConnector.queryReadonly(mysqlConfig, `drop table ${mysqlTable}`, []),
    ).rejects.toThrow(/read_only/);
    await expect(
      databaseSourceConnector.queryReadonly(mysqlConfig, "select * from other_table", []),
    ).rejects.toThrow(/table_not_allowed/);
  });
});
