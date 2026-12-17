import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeDatabaseConnectionPools,
  databaseSourceConnector,
  validateDatabaseConfigShape,
} from "../src/source-connectors/index.js";

const dir = mkdtempSync("/tmp/opencode/db-table-sync-");
const sqlitePath = join(dir, "tables.sqlite");
const sqliteRef = "SOURCE_TABLE_SYNC_SQLITE";
const orders = { name: "orders", primary_key: "id", columns: ["id", "name", "note"] };

function setupDatabase(): DatabaseSync {
  const db = new DatabaseSync(sqlitePath);
  db.exec(`
    create table orders (id integer primary key, name text not null, note text);
    create table items (id integer primary key, label text);
  `);
  const insertOrder = db.prepare("insert into orders (id, name, note) values (?, ?, ?)");
  insertOrder.run(1, "alpha", "line1");
  insertOrder.run(2, "beta|gamma", "a\nb");
  db.prepare("insert into items (id, label) values (1, 'thing')").run();
  return db;
}

describe("database table sync connector", () => {
  beforeAll(() => {
    process.env[sqliteRef] = sqlitePath;
    setupDatabase().close();
  });

  afterAll(async () => {
    delete process.env[sqliteRef];
    await closeDatabaseConnectionPools();
    rmSync(dir, { recursive: true, force: true });
  });

  const config = {
    dsn_ref: sqliteRef,
    schema: "main",
    tables: [
      orders,
      { name: "items", primary_key: "id", columns: ["id", "label"] },
    ],
    batch_size: 1,
    sync_mode: "table",
  };

  it("validates the sync mode and defaults to rows", () => {
    expect(validateDatabaseConfigShape(config).syncMode).toBe("table");
    expect(validateDatabaseConfigShape({ ...config, sync_mode: undefined }).syncMode).toBe(
      "rows",
    );
    expect(() => validateDatabaseConfigShape({ ...config, sync_mode: "other" })).toThrow(
      /sync_mode_must_be_rows_or_table/,
    );
  });

  it("emits one deterministic schema-and-rows document per table", async () => {
    const page = await databaseSourceConnector.list({
      sourceId: 1,
      config,
      cursor: null,
      limit: 10,
    });
    expect(page.exhausted).toBe(true);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => item.externalId)).toEqual([
      "table:orders",
      "table:items",
    ]);

    const table = page.items[0]!;
    expect(table.title).toBe("orders");
    expect(table.mimeType).toBe("text/markdown");
    expect(table.content).toContain("# orders");
    expect(table.content).toContain("## Schema");
    expect(table.content).toContain("| id | INTEGER | false | true |");
    expect(table.content).toContain("## Rows");
    expect(table.content).toContain("| id | name | note |");
    expect(table.content).toContain("| 1 | alpha | line1 |");
    expect(table.content).toContain("| 2 | beta\\|gamma | a b |");
    expect(table.revision).toBe(
      createHash("sha256").update(table.content ?? "").digest("hex"),
    );

    const fetched = await databaseSourceConnector.fetch(table);
    expect(fetched.mime).toBe("text/markdown");
    expect(fetched.revision).toBe(table.revision);
    expect(fetched.bytes.toString("utf8")).toBe(table.content);

    const again = await databaseSourceConnector.list({
      sourceId: 1,
      config,
      cursor: {},
      limit: 10,
    });
    expect(again.items).toEqual(page.items);
  });

  it("skips dropped tables so the next full sync removes their documents", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec("create table gone (id integer primary key, value text)");
    db.exec("insert into gone values (1, 'old')");
    db.close();
    const withGone = {
      ...config,
      tables: [
        orders,
        { name: "gone", primary_key: "id", columns: ["id", "value"] },
      ],
    };
    const before = await databaseSourceConnector.list({
      sourceId: 1,
      config: withGone,
      cursor: null,
      limit: 10,
    });
    expect(before.items.map((item) => item.externalId)).toEqual([
      "table:orders",
      "table:gone",
    ]);

    const drop = new DatabaseSync(sqlitePath);
    drop.exec("drop table gone");
    drop.close();

    const after = await databaseSourceConnector.list({
      sourceId: 1,
      config: withGone,
      cursor: null,
      limit: 10,
    });
    expect(after.items.map((item) => item.externalId)).toEqual(["table:orders"]);
    expect(after.nextCursor).toBeNull();
    expect(after.exhausted).toBe(true);
  });

  it("caps rendered rows and marks truncated tables", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      create table big_rows (id integer primary key);
      begin;
    `);
    const insert = db.prepare("insert into big_rows (id) values (?)");
    for (let id = 1; id <= 1001; id += 1) {
      insert.run(id);
    }
    db.exec("commit");
    db.close();

    const page = await databaseSourceConnector.list({
      sourceId: 1,
      config: {
        dsn_ref: sqliteRef,
        schema: "main",
        tables: [{ name: "big_rows", primary_key: "id", columns: ["id"] }],
        batch_size: 1000,
        sync_mode: "table",
      },
      cursor: null,
      limit: 1,
    });
    const content = page.items[0]!.content ?? "";
    expect(content).toContain("| 1000 |");
    expect(content).not.toContain("| 1001 |");
    expect(content).toContain("Truncated: row or size limit reached.");
  });
});
