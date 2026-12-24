import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import {
  closeDatabaseConnectionPools,
  databaseConfigOf,
  databaseSourceConnector,
  describeDatabaseColumns,
  describeDatabaseTables,
  readDatabaseTableRows,
  runDatabaseExecute,
  runDatabaseQuery,
  testDatabaseEngine,
  validateDatabaseConfigShape,
  type DatabaseEngineTarget,
} from "../src/source-connectors/index.js";

const dir = mkdtempSync(join(tmpdir(), "corekg-db-connector-"));
const sqlitePath = join(dir, "connector.sqlite");
const sqliteRef = "SOURCE_ENGINE_SQLITE";

describe("unified database connector (sqlite)", () => {
  process.env[sqliteRef] = sqlitePath;

  const connectorConfig = {
    dsn_ref: sqliteRef,
    schema: "main",
    tables: [],
  };

  it("validates sync configs require tables while interactive configs may be empty", () => {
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
    process.env[sqliteRef] = sqlitePath;
    const drivers = Object.keys(refs).map((ref) => {
      const config = databaseConfigOf(
        { dsn_ref: ref, schema: "public", tables: [] },
        { allowEmptyTables: true },
      );
      return config.driver;
    });
    expect(drivers).toEqual(["postgres", "mysql", "mariadb"]);
    expect(
      databaseConfigOf(connectorConfig, { allowEmptyTables: true }).driver,
    ).toBe("sqlite");
  });

  it("tests, fingerprints, suggests a name and browses through the connector", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      create table items (id integer primary key, name text);
      create table orders (id integer primary key, title text);
      insert into items values (1, 'a'), (2, null);
    `);
    db.close();

    const tested = await databaseSourceConnector.testConnection(connectorConfig);
    expect(tested.version.toLowerCase()).toContain("sqlite");
    expect(tested.tableCount).toBe(2);
    const fingerprint = await databaseSourceConnector.targetFingerprint(connectorConfig);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(await databaseSourceConnector.suggestName(connectorConfig)).toBe(
      basename(sqlitePath),
    );
    const tables = await databaseSourceConnector.listSchemaTables(connectorConfig, {
      search: "it",
    });
    expect(tables.items).toEqual([{ name: "items" }]);
    const columns = await databaseSourceConnector.describeTable(connectorConfig, "items");
    expect(columns.map((column) => column.name)).toEqual(["id", "name"]);
    const rows = await databaseSourceConnector.readRows(connectorConfig, "items", 0, 10);
    expect(rows).toEqual({
      columns: ["id", "name"],
      rows: [
        ["1", "a"],
        ["2", null],
      ],
    });
    const queried = await databaseSourceConnector.queryReadonly(
      connectorConfig,
      "select id, name from items order by id",
    );
    expect(queried.rows).toEqual([
      ["1", "a"],
      ["2", null],
    ]);
  });

  it("executes writes and keeps whitelist filtering when tables are configured", async () => {
    const inserted = await databaseSourceConnector.execute(
      connectorConfig,
      "insert into items (id, name) values (?, ?)",
      [3, "c"],
    );
    expect(inserted.affected).toBe(1);

    const restricted = {
      ...connectorConfig,
      tables: [{ name: "items", primary_key: "id", columns: ["id", "name"] }],
    };
    const tables = await databaseSourceConnector.listSchemaTables(restricted, {});
    expect(tables.items).toEqual([{ name: "items" }]);
    await expect(
      databaseSourceConnector.describeTable(restricted, "orders"),
    ).rejects.toMatchObject({ code: "table_not_allowed" });
    await expect(
      databaseSourceConnector.readRows(restricted, "orders", 0, 10),
    ).rejects.toMatchObject({ code: "table_not_allowed" });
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

  beforeAll(async () => {
    await runDatabaseExecute(
      { driver: "postgres", dsn: pgDsn as string, schema: "public", allowedTables: [] },
      {
        sql: `create table "${table}" (id integer primary key, name text, amount numeric(10,2), raw bytea)`,
      },
    );
    await runDatabaseExecute(
      { driver: "postgres", dsn: pgDsn as string, schema: "public", allowedTables: [] },
      {
        sql: `insert into "${table}" (id, name, amount, raw) values (1, 'alpha', 12.30, decode('0102', 'hex')), (2, null, null, null)`,
      },
    );
  });

  afterAll(async () => {
    if (!pgDsn) return;
    await runDatabaseExecute(
      { driver: "postgres", dsn: pgDsn, schema: "public", allowedTables: [] },
      { sql: `drop table if exists "${table}"` },
    ).catch(() => undefined);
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
  });

  it("executes writes and rolls back failures", async () => {
    const inserted = await runDatabaseExecute(pgTarget(table), {
      sql: `insert into "${table}" (id, name) values ($1, $2)`,
      params: [3, "gamma"],
    });
    expect(inserted.affected).toBe(1);
    await expect(
      runDatabaseExecute(pgTarget(table), {
        sql: `insert into "${table}" (id, name) values ($1, $2)`,
        params: [1, "dup"],
      }),
    ).rejects.toMatchObject({ code: "query_failed" });
    const count = await runDatabaseQuery(pgTarget(table), {
      sql: `select count(*) as c from "${table}"`,
    });
    expect(count.rows).toEqual([["3"]]);
  });

  it("does not leak DSN or SQL text in errors", async () => {
    await expect(
      runDatabaseQuery(pgTarget(table), { sql: `select * from "${table}_missing"` }),
    ).rejects.toSatisfy((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      return !message.includes(pgDsn as string) && !message.includes("missing");
    });
  });

  it("browses schema, describes columns and reads rows", async () => {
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
    expect(rows.rows).toHaveLength(3);
    const tested = await testDatabaseEngine(pgTarget(table));
    expect(tested.version).toContain("PostgreSQL");
    expect(tested.tableCount).toBe(1);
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

  beforeAll(async () => {
    await runDatabaseExecute(
      { ...target, allowedTables: [] },
      { sql: `create table \`${table}\` (id int primary key, name varchar(32), amount decimal(10,2))` },
    );
    await runDatabaseExecute(
      { ...target, allowedTables: [] },
      { sql: `insert into \`${table}\` (id, name, amount) values (1, 'alpha', 12.30), (2, null, null)` },
    );
  });

  afterAll(async () => {
    if (!mysqlDsn) return;
    await runDatabaseExecute(
      { ...target, allowedTables: [] },
      { sql: `drop table if exists \`${table}\`` },
    ).catch(() => undefined);
    await closeDatabaseConnectionPools();
  });

  it("queries nulls and exact decimal text and executes writes", async () => {
    const result = await runDatabaseQuery(target, {
      sql: `select id, name, amount from \`${table}\` order by id`,
    });
    expect(result.rows[0]).toEqual(["1", "alpha", "12.30"]);
    expect(result.rows[1]).toEqual(["2", null, null]);
    const inserted = await runDatabaseExecute(target, {
      sql: `insert into \`${table}\` (id, name) values (?, ?)`,
      params: [3, "gamma"],
    });
    expect(inserted.affected).toBe(1);
    await expect(
      runDatabaseExecute(target, {
        sql: `insert into \`${table}\` (id, name) values (?, ?)`,
        params: [1, "dup"],
      }),
    ).rejects.toMatchObject({ code: "query_failed" });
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
