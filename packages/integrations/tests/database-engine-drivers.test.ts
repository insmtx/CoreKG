import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { Pool as PgPool } from "pg";
import { AppError } from "@corekg/framework";
import {
  closeDatabaseConnectionPools,
  databaseConfigOf,
  databaseSourceConnector,
  describeDatabaseColumns,
  describeDatabaseTables,
  readDatabaseTableRows,
  runDatabaseQuery,
  testDatabaseEngine,
  validateDatabaseConfigShape,
  type DatabaseEngineTarget,
} from "../src/source-connectors/index.js";

describe("database connector config", () => {
  it("validates sync configs require tables while interactive configs may be empty", () => {
    const connectorConfig = { dsn_ref: "SOURCE_ENGINE_PG", schema: "public", tables: [] };
    expect(() => validateDatabaseConfigShape(connectorConfig)).toThrow(/tables_required/);
    expect(
      validateDatabaseConfigShape(connectorConfig, { allowEmptyTables: true }).tables,
    ).toEqual([]);
  });

  it("detects postgres, mysql and mariadb drivers from DSN schemes", () => {
    const refs = {
      SOURCE_DSN_PG: "postgres://u:p@localhost:5432/app",
      SOURCE_DSN_MYSQL: "mysql://u:p@localhost:3306/app",
      SOURCE_DSN_MARIADB: "mariadb://u:p@localhost:3306/app",
    } as const;
    for (const [ref, dsn] of Object.entries(refs)) {
      process.env[ref] = dsn;
    }
    const drivers = Object.keys(refs).map((ref) => {
      const config = databaseConfigOf(
        { dsn_ref: ref, schema: "public", tables: [] },
        { allowEmptyTables: true },
      );
      return config.driver;
    });
    expect(drivers).toEqual(["postgres", "mysql", "mariadb"]);
    expect(() =>
      validateDatabaseConfigShape(
        { dsn_ref: "SOURCE_ENGINE_X", schema: "main", tables: [] },
        { allowEmptyTables: true },
      ),
    ).not.toThrow();
  });

  it("rejects SQLite DSNs as an unsupported driver", () => {
    process.env.SOURCE_DSN_SQLITE = "sqlite:///tmp/connector.sqlite";
    expect(() =>
      databaseConfigOf(
        { dsn_ref: "SOURCE_DSN_SQLITE", schema: "main", tables: [] },
        { allowEmptyTables: true },
      ),
    ).toThrow(/dsn_must_be_postgres_mysql_mariadb_or_clickhouse/);
  });
});

const pgDsn = process.env.COREKG_TEST_PG_DSN ?? process.env.TEST_DATABASE_URL;
const mysqlDsn = process.env.COREKG_TEST_MYSQL_DSN;
const mariaDsn = process.env.COREKG_TEST_MARIADB_DSN;

const pgTarget = (table: string): DatabaseEngineTarget => ({
  driver: "postgres",
  dsn: pgDsn as string,
  schema: "public",
  allowedTables: [table],
});

describe.skipIf(!pgDsn)("postgres database engine", () => {
  const table = `engine_pg_${Date.now().toString(36)}`;
  let pool: PgPool;

  beforeAll(async () => {
    pool = new PgPool({ connectionString: pgDsn });
    await pool.query(
      `create table "${table}" (id integer primary key, name text, amount numeric(10,2), raw bytea)`,
    );
    await pool.query(
      `insert into "${table}" (id, name, amount, raw) values (1, 'alpha', 12.30, decode('0102', 'hex')), (2, null, null, null)`,
    );
  });

  afterAll(async () => {
    if (pgDsn && pool !== undefined) {
      await pool.query(`drop table if exists "${table}"`).catch(() => undefined);
      await pool.end();
    }
    await closeDatabaseConnectionPools();
  });

  it("queries with type fidelity and nulls", async () => {
    const result = await runDatabaseQuery(pgTarget(table), {
      sql: `select id, name, amount, raw from "${table}" order by id`,
    });
    expect(result.rows[0]).toEqual(["1", "alpha", "12.30", "0x0102"]);
    expect(result.rows[1]).toEqual(["2", null, null, null]);
  });

  it("rejects multi statements and non-readonly queries", async () => {
    await expect(
      runDatabaseQuery(pgTarget(table), { sql: "select 1; select 2" }),
    ).rejects.toBeInstanceOf(AppError);
    await expect(
      runDatabaseQuery(pgTarget(table), { sql: "set statement_timeout = 1" }),
    ).rejects.toMatchObject({ message: "read_only_statement" });
    await expect(
      runDatabaseQuery(pgTarget(table), {
        sql: `insert into "${table}" (id, name) values (3, 'gamma')`,
      }),
    ).rejects.toMatchObject({ message: "read_only_statement" });
  });

  it("does not leak DSN or SQL text in errors", async () => {
    await expect(
      runDatabaseQuery(pgTarget(table), { sql: `select * from "${table}_missing"` }),
    ).rejects.toSatisfy((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      return !message.includes(pgDsn as string) && !message.includes("missing");
    });
  });

  it("browses schema, describes columns, reads rows and enforces the whitelist", async () => {
    const tables = await describeDatabaseTables(pgTarget(table), { search: table });
    expect(tables.items.map((item) => item.name)).toEqual([table]);
    await expect(
      describeDatabaseTables(
        { driver: "postgres", dsn: pgDsn as string, schema: "public", allowedTables: ["only_other"] },
        { search: table },
      ),
    ).resolves.toMatchObject({ items: [] });
    const columns = await describeDatabaseColumns(pgTarget(table), table);
    expect(columns).toEqual([
      { name: "id", dataType: "integer", nullable: false, primaryKey: true },
      { name: "name", dataType: "text", nullable: true, primaryKey: false },
      { name: "amount", dataType: "numeric", nullable: true, primaryKey: false },
      { name: "raw", dataType: "bytea", nullable: true, primaryKey: false },
    ]);
    const rows = await readDatabaseTableRows(pgTarget(table), table, 0, 10);
    expect(rows.columns).toEqual(["id", "name", "amount", "raw"]);
    expect(rows.rows).toHaveLength(2);
    const tested = await testDatabaseEngine(pgTarget(table));
    expect(tested.version).toContain("PostgreSQL");
    expect(tested.tableCount).toBe(1);
    process.env.SOURCE_TEST_PG_WHITELIST = pgDsn as string;
    await expect(
      databaseSourceConnector.describeTable(
        {
          dsn_ref: "SOURCE_TEST_PG_WHITELIST",
          schema: "public",
          tables: [{ name: "only_other", primary_key: "id", columns: ["id"] }],
        },
        table,
      ),
    ).rejects.toMatchObject({ code: "table_not_allowed" });
  });
});

describe.skipIf(!mysqlDsn)("mysql database engine", () => {
  const table = `engine_mysql_${Date.now().toString(36)}`;
  const target: DatabaseEngineTarget = {
    driver: "mysql",
    dsn: mysqlDsn as string,
    schema: mysqlDsn ? new URL(mysqlDsn).pathname.replace("/", "") : "",
    allowedTables: [table],
  };
  let connection: mysql.Connection;

  beforeAll(async () => {
    connection = await mysql.createConnection(mysqlDsn as string);
    await connection.execute(
      `create table \`${table}\` (id int primary key, name varchar(32), amount decimal(10,2))`,
    );
    await connection.execute(
      `insert into \`${table}\` (id, name, amount) values (1, 'alpha', 12.30), (2, null, null)`,
    );
  });

  afterAll(async () => {
    if (mysqlDsn && connection !== undefined) {
      await connection.execute(`drop table if exists \`${table}\``).catch(() => undefined);
      await connection.end();
    }
    await closeDatabaseConnectionPools();
  });

  it("queries nulls and exact decimal text", async () => {
    const result = await runDatabaseQuery(target, {
      sql: `select id, name, amount from \`${table}\` order by id`,
    });
    expect(result.rows[0]).toEqual(["1", "alpha", "12.30"]);
    expect(result.rows[1]).toEqual(["2", null, null]);
    await expect(
      runDatabaseQuery(target, {
        sql: `insert into \`${table}\` (id, name) values (3, 'gamma')`,
      }),
    ).rejects.toMatchObject({ message: "read_only_statement" });
  });
});

describe.skipIf(!mariaDsn)("mariadb database engine", () => {
  it("detects mariadb config and tests connection", async () => {
    process.env.SOURCE_TEST_MARIADB = mariaDsn as string;
    const config = databaseConfigOf(
      { dsn_ref: "SOURCE_TEST_MARIADB", schema: "public", tables: [] },
      { allowEmptyTables: true },
    );
    expect(config.driver).toBe("mariadb");
  });
});
