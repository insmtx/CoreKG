import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  describeDatabaseColumns,
  describeDatabaseTables,
  runDatabaseExecute,
  runDatabaseQuery,
  testDatabaseEngine,
  type DatabaseEngineTarget,
} from "../src/source-connectors/index.js";

const dir = mkdtempSync(join(tmpdir(), "corekg-db-engine-"));
const dbPath = join(dir, "test.sqlite");

const target = (over: Partial<DatabaseEngineTarget> = {}): DatabaseEngineTarget => ({
  driver: "sqlite",
  dsn: dbPath,
  schema: "main",
  allowedTables: [],
  ...over,
});

describe("sqlite database engine", () => {
  beforeAll(() => {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      create table items (
        id integer primary key,
        name text,
        amount real,
        payload blob
      );
      create table orders (id integer primary key, title text);
      create table "audit log" (id integer);
      create table users (id integer primary key, email text);
      insert into items (id, name, amount, payload) values
        (1, 'alpha', 1.5, x'0102'),
        (2, null, null, null),
        (9007199254740993, 'big', 2.25, x'ff');
      insert into orders values (1, 'one');
      insert into users values (1, 'a@b.c');
    `);
    db.close();
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("queries rows preserving null, bigint, real and blob values", async () => {
    const result = await runDatabaseQuery(target(), {
      sql: "select id, name, amount, payload from items order by id",
      params: [],
    });
    expect(result.columns).toEqual(["id", "name", "amount", "payload"]);
    expect(result.rows).toEqual([
      ["1", "alpha", "1.5", "0x0102"],
      ["2", null, null, null],
      ["9007199254740993", "big", "2.25", "0xff"],
    ]);
    expect(result.truncated).toBe(false);
    expect(result.rowCount).toBe(3);
  });

  it("executes inserts and updates and returns affected rows", async () => {
    const inserted = await runDatabaseExecute(target(), {
      sql: "insert into items (id, name) values (?, ?)",
      params: [3, "gamma"],
    });
    expect(inserted.affected).toBe(1);
    const updated = await runDatabaseExecute(target(), {
      sql: "update items set name = ? where id = ?",
      params: ["delta", 3],
    });
    expect(updated.affected).toBe(1);
    const queried = await runDatabaseQuery(target(), {
      sql: "select name from items where id = ?",
      params: [3],
    });
    expect(queried.rows).toEqual([["delta"]]);
  });

  it("rolls back a failed write without leaving partial changes", async () => {
    const before = await runDatabaseQuery(target(), {
      sql: "select count(*) as c from items",
    });
    await expect(
      runDatabaseExecute(target(), {
        sql: "insert into items (id, name) values (?, ?)",
        params: [1, "duplicate"],
      }),
    ).rejects.toThrow();
    const after = await runDatabaseQuery(target(), {
      sql: "select count(*) as c from items",
    });
    expect(after.rows).toEqual(before.rows);
  });

  it("rejects multi statements and dangerous sqlite statements", async () => {
    await expect(runDatabaseQuery(target(), { sql: "select 1; select 2" })).rejects.toThrow();
    await expect(runDatabaseQuery(target(), { sql: "pragma table_info(items)" })).rejects.toThrow();
    await expect(
      runDatabaseExecute(target(), { sql: "attach database '/tmp/x.db' as x" }),
    ).rejects.toThrow();
    await expect(
      runDatabaseQuery(target(), { sql: "select load_extension('evil')" }),
    ).rejects.toThrow();
    await expect(runDatabaseQuery(target(), { sql: "begin" })).rejects.toThrow();
  });

  it("rejects relative and missing sqlite paths", async () => {
    await expect(runDatabaseQuery(target({ dsn: "relative.sqlite" }), { sql: "select 1" })).rejects.toThrow();
    await expect(
      runDatabaseQuery(target({ dsn: join(dir, "missing.sqlite") }), { sql: "select 1" }),
    ).rejects.toThrow();
    await expect(
      runDatabaseQuery(target({ dsn: `sqlite:${dbPath}` }), { sql: "select 1 as x" }),
    ).resolves.toBeDefined();
  });

  it("lists tables with search, offset, truncation and whitelist filtering", async () => {
    const all = await describeDatabaseTables(target(), {});
    expect(all.items.map((item) => item.name)).toEqual(["audit log", "items", "orders", "users"]);
    const searched = await describeDatabaseTables(target(), { search: "ORD" });
    expect(searched.items.map((item) => item.name)).toEqual(["orders"]);
    const paged = await describeDatabaseTables(target(), { offset: 2 });
    expect(paged.items.map((item) => item.name)).toEqual(["orders", "users"]);
    const limited = await describeDatabaseTables(target(), {});
    expect(limited.truncated).toBe(false);
    const whitelisted = await describeDatabaseTables(target({ allowedTables: ["items"] }), {});
    expect(whitelisted.items.map((item) => item.name)).toEqual(["items"]);
  });

  it("describes columns with type, nullability and primary key metadata", async () => {
    const columns = await describeDatabaseColumns(target(), "items");
    expect(columns).toEqual([
      { name: "id", dataType: "INTEGER", nullable: false, primaryKey: true },
      { name: "name", dataType: "TEXT", nullable: true, primaryKey: false },
      { name: "amount", dataType: "REAL", nullable: true, primaryKey: false },
      { name: "payload", dataType: "BLOB", nullable: true, primaryKey: false },
    ]);
    const users = await describeDatabaseColumns(target(), "users");
    expect(users.find((column) => column.name === "email")?.nullable).toBe(true);
  });

  it("truncates results at row and byte limits", async () => {
    const db = new DatabaseSync(dbPath);
    db.exec("create table big (id integer primary key, body text)");
    const insert = db.prepare("insert into big (id, body) values (?, ?)");
    for (let i = 1; i <= 250; i += 1) insert.run(i, "x");
    db.exec(`insert into big (id, body) values (999, '${"y".repeat(600 * 1024)}')`);
    db.close();

    const rows = await runDatabaseQuery(target(), { sql: "select id from big where id <= 250 order by id" });
    expect(rows.rows).toHaveLength(200);
    expect(rows.truncated).toBe(true);
    const bytes = await runDatabaseQuery(target(), { sql: "select body from big where id = 999" });
    expect(bytes.rows).toHaveLength(0);
    expect(bytes.truncated).toBe(true);
    const adjusted = await runDatabaseQuery(
      target(),
      { sql: "select id from big where id <= 250 order by id" },
      { maxRows: 250, maxBytes: 512 * 1024 },
    );
    expect(adjusted.rows).toHaveLength(250);
    expect(adjusted.truncated).toBe(false);
  });

  it("tests the connection and returns version and table count", async () => {
    const result = await testDatabaseEngine(target());
    expect(result.version.toLowerCase()).toContain("sqlite");
    expect(result.tableCount).toBe(5);
    expect(result.tablesTruncated).toBe(false);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
  });
});
