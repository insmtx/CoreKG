import { randomBytes } from "node:crypto";
import { Pool as PgPool } from "pg";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeDatabaseConnectionPools,
  databaseSourceConnector,
  databaseConfigOf,
} from "../src/source-connectors/index.js";

const pgUrl = process.env.TEST_DATABASE_URL;
const mysqlUrl = process.env.TEST_SOURCE_MYSQL_URL;
const suffix = randomBytes(4).toString("hex");
const pgTable = `source_conn_test_${suffix}`;
const mysqlTable = `source_conn_test_${suffix}`;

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
  });

  afterAll(async () => {
    await pool.query(`drop table if exists public."${pgTable}"`);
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
    expect(first.nextCursor).toEqual({ table: 0, after: 2 });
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
});

describe.skipIf(!mysqlUrl)("database connector (mysql)", () => {
  let pool: mysql.Pool;

  beforeAll(async () => {
    process.env.SOURCE_TEST_MYSQL = mysqlUrl as string;
    pool = mysql.createPool(mysqlUrl as string);
    await pool.query(
      `create table \`${mysqlTable}\` (id int primary key, name varchar(32) not null)`,
    );
    await pool.query(`insert into \`${mysqlTable}\` (id, name) values (1, 'a'), (2, 'b')`);
  });

  afterAll(async () => {
    await pool.query(`drop table if exists \`${mysqlTable}\``);
    await pool.end();
    delete process.env.SOURCE_TEST_MYSQL;
    await closeDatabaseConnectionPools();
  });

  it("reads mysql rows through a read-only transaction", async () => {
    const config = {
      dsn_ref: "SOURCE_TEST_MYSQL",
      schema: new URL(mysqlUrl as string).pathname.replace("/", ""),
      tables: [{ name: mysqlTable, primary_key: "id", columns: ["id", "name"] }],
      batch_size: 10,
    };
    const page = await databaseSourceConnector.list({
      sourceId: 1,
      config,
      cursor: null,
      limit: 10,
    });
    expect(page.items.map((item) => JSON.parse(item.content ?? "{}"))).toEqual([
      { id: "1", name: "a" },
      { id: "2", name: "b" },
    ]);
    expect(page.exhausted).toBe(true);
  });
});
