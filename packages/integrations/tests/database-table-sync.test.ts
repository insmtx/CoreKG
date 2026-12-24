import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeDatabaseConnectionPools,
  databaseSourceConnector,
  validateDatabaseConfigShape,
} from "../src/source-connectors/index.js";

const dir = mkdtempSync(join(tmpdir(), "corekg-db-table-sync-"));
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
  it("syncs keyless tables and views with deterministic content-hash ids", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      create table keyless_src (kind text, value text);
      insert into keyless_src (kind, value) values
        ('a', null), ('a', ''), ('a', 'x'), ('b', 'y');
      create view keyless_view as select kind, value from keyless_src;
    `);
    db.close();
    const rowsConfig = {
      dsn_ref: sqliteRef,
      schema: "main",
      tables: [
        { name: "keyless_src", columns: ["kind", "value"] },
        { name: "keyless_view", columns: ["kind", "value"] },
      ],
      batch_size: 2,
    };
    const first = await databaseSourceConnector.list({
      sourceId: 1,
      config: rowsConfig,
      cursor: null,
      limit: 10,
    });
    expect(first.items).toHaveLength(4);
    expect(first.nextCursor).toEqual({ table: 1, after: null });
    expect(first.exhausted).toBe(false);

    const second = await databaseSourceConnector.list({
      sourceId: 1,
      config: rowsConfig,
      cursor: first.nextCursor,
      limit: 10,
    });
    expect(second.items).toHaveLength(4);
    expect(second.nextCursor).toBeNull();
    expect(second.exhausted).toBe(true);

    const ids = [...first.items, ...second.items].map((item) => item.externalId);
    expect(new Set(ids).size).toBe(8);
    for (const item of [...first.items, ...second.items]) {
      expect(item.externalId).toMatch(/^keyless_(?:src|view):[0-9a-f]{64}$/);
      expect(item.revision).toBe(item.externalId.split(":")[1]);
    }
    const nullAndEmpty = first.items.filter((item) => item.content?.includes('"kind":"a"'));
    expect(nullAndEmpty).toHaveLength(3);
    expect(new Set(nullAndEmpty.map((item) => item.externalId)).size).toBe(3);

    const again = await databaseSourceConnector.list({
      sourceId: 1,
      config: rowsConfig,
      cursor: null,
      limit: 10,
    });
    expect(again.items).toEqual(first.items);
  });

  it("changes content-hash ids and table revisions when keyless rows update", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      create table mut_src (k text, v text);
      insert into mut_src (k, v) values ('a', '1'), ('b', '2');
      create view mut_view as select k, v from mut_src;
    `);
    db.close();
    const rowsConfig = {
      dsn_ref: sqliteRef,
      schema: "main",
      tables: [{ name: "mut_src", columns: ["k", "v"] }],
      batch_size: 10,
    };
    const beforePage = await databaseSourceConnector.list({
      sourceId: 1,
      config: rowsConfig,
      cursor: null,
      limit: 10,
    });
    const beforeA = beforePage.items.find((item) => item.content?.includes('"k":"a"'))!;
    const beforeB = beforePage.items.find((item) => item.content?.includes('"k":"b"'))!;

    const tableConfig = {
      dsn_ref: sqliteRef,
      schema: "main",
      tables: [{ name: "mut_view", columns: ["k", "v"] }],
      batch_size: 10,
      sync_mode: "table",
    };
    const beforeTable = await databaseSourceConnector.list({
      sourceId: 1,
      config: tableConfig,
      cursor: null,
      limit: 10,
    });
    const beforeDoc = beforeTable.items[0]!;

    const update = new DatabaseSync(sqlitePath);
    update.exec("update mut_src set v = 'changed' where k = 'a'");
    update.close();

    const afterPage = await databaseSourceConnector.list({
      sourceId: 1,
      config: rowsConfig,
      cursor: null,
      limit: 10,
    });
    const afterChanged = afterPage.items.find((item) => item.content?.includes('"k":"a"'))!;
    const afterB = afterPage.items.find((item) => item.content?.includes('"k":"b"'))!;
    expect(afterChanged.externalId).not.toBe(beforeA.externalId);
    expect(afterChanged.revision).not.toBe(beforeA.revision);
    expect(afterChanged.content).toContain('"v":"changed"');
    expect(beforePage.items.map((item) => item.externalId)).not.toContain(afterChanged.externalId);
    expect(afterB.externalId).toBe(beforeB.externalId);

    const afterTable = await databaseSourceConnector.list({
      sourceId: 1,
      config: tableConfig,
      cursor: null,
      limit: 10,
    });
    const afterDoc = afterTable.items[0]!;
    expect(afterDoc.externalId).toBe("table:mut_view");
    expect(afterDoc.revision).not.toBe(beforeDoc.revision);
    expect(afterDoc.content).toContain("changed");

    const remove = new DatabaseSync(sqlitePath);
    remove.exec("delete from mut_src where k = 'b'");
    remove.close();
    const afterDelete = await databaseSourceConnector.list({
      sourceId: 1,
      config: rowsConfig,
      cursor: null,
      limit: 10,
    });
    expect(afterDelete.items.map((item) => item.externalId)).not.toContain(beforeB.externalId);
    expect(afterDelete.items).toHaveLength(1);
  });

  it("uses configured key columns and rejects missing ones", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      create table keyed_source (tenant text, code text, amount text);
      insert into keyed_source (tenant, code, amount) values
        ('t1', 'a', '10'), ('t1', 'b', '20'), ('t2', 'a', '30');
      create view keyed_view as select tenant, code, amount from keyed_source;
    `);
    db.close();
    const config = {
      dsn_ref: sqliteRef,
      schema: "main",
      tables: [
        {
          name: "keyed_view",
          key_columns: ["tenant", "code"],
          columns: ["tenant", "code", "amount"],
        },
      ],
      batch_size: 1,
    };
    const first = await databaseSourceConnector.list({
      sourceId: 1,
      config,
      cursor: null,
      limit: 10,
    });
    expect(first.items.map((item) => item.externalId)).toEqual([
      "keyed_view:t1:a",
      "keyed_view:t1:b",
      "keyed_view:t2:a",
    ]);
    expect(first.exhausted).toBe(true);
    const target = first.items.find((item) => item.externalId === "keyed_view:t1:a")!;

    const db2 = new DatabaseSync(sqlitePath);
    db2.exec("update keyed_source set amount = '99' where tenant = 't1' and code = 'a'");
    db2.close();
    const after = await databaseSourceConnector.list({
      sourceId: 1,
      config,
      cursor: null,
      limit: 10,
    });
    const updated = after.items.find((item) => item.externalId === "keyed_view:t1:a")!;
    expect(updated.externalId).toBe(target.externalId);
    expect(updated.revision).not.toBe(target.revision);
    expect(updated.content).toContain('"amount":"99"');

    expect(() =>
      validateDatabaseConfigShape({
        ...config,
        tables: [{ name: "keyed_view", key_columns: ["missing"], columns: ["tenant", "code"] }],
      }),
    ).toThrow(/key_columns_must_be_listed/);
    expect(() =>
      validateDatabaseConfigShape({
        ...config,
        tables: [{ name: "keyed_view", key_columns: [], columns: ["tenant"] }],
      }),
    ).toThrow(/key_columns_required/);
    await expect(
      databaseSourceConnector.list({
        sourceId: 1,
        config: {
          ...config,
          tables: [
            {
              name: "keyed_view",
              key_columns: ["ghost"],
              columns: ["tenant", "ghost"],
            },
          ],
        },
        cursor: null,
        limit: 10,
      }),
    ).rejects.toThrow(/key_column_not_found/);
  });

  it("discovers the actual primary key and keeps keyset pagination", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      create table discover_rows (id integer primary key, label text);
      insert into discover_rows (id, label) values (1, 'one'), (2, 'two'), (3, 'three');
    `);
    db.close();
    const config = {
      dsn_ref: sqliteRef,
      schema: "main",
      tables: [{ name: "discover_rows", columns: ["id", "label"] }],
      batch_size: 2,
    };
    const first = await databaseSourceConnector.list({
      sourceId: 1,
      config,
      cursor: null,
      limit: 10,
    });
    expect(first.items.map((item) => item.externalId)).toEqual([
      "discover_rows:1",
      "discover_rows:2",
    ]);
    expect(first.nextCursor).toEqual({ table: 0, after: "2" });
    expect(first.exhausted).toBe(false);

    const second = await databaseSourceConnector.list({
      sourceId: 1,
      config,
      cursor: first.nextCursor,
      limit: 10,
    });
    expect(second.items.map((item) => item.externalId)).toEqual(["discover_rows:3"]);
    expect(second.nextCursor).toBeNull();
    expect(second.exhausted).toBe(true);
  });

  it("fetches keyless views beyond the readonly row cap without truncation", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec(`
      create table wide_source (id integer, label text);
      create view wide_view as select id, label from wide_source;
    `);
    const insert = db.prepare("insert into wide_source (id, label) values (?, ?)");
    for (let id = 1; id <= 250; id += 1) {
      insert.run(id, `label-${id}`);
    }
    db.close();
    const page = await databaseSourceConnector.list({
      sourceId: 1,
      config: {
        dsn_ref: sqliteRef,
        schema: "main",
        tables: [{ name: "wide_view", columns: ["id", "label"] }],
        batch_size: 100,
        sync_mode: "table",
      },
      cursor: null,
      limit: 1,
    });
    const doc = page.items[0]!;
    expect(doc.externalId).toBe("table:wide_view");
    expect(doc.content).toContain("| 250 | label-250 |");
    expect(doc.content).not.toContain("Truncated:");
    expect(doc.content?.match(/\| label-/g)).toHaveLength(250);
  });

  it("lists all keyless rows up to the sync row limit past the readonly cap", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec("create table keyless_250 (id integer, label text); begin;");
    const insert = db.prepare("insert into keyless_250 (id, label) values (?, ?)");
    for (let id = 1; id <= 250; id += 1) {
      insert.run(id, `label-${id}`);
    }
    db.exec("commit");
    db.close();
    const page = await databaseSourceConnector.list({
      sourceId: 1,
      config: {
        dsn_ref: sqliteRef,
        schema: "main",
        tables: [{ name: "keyless_250", columns: ["id", "label"] }],
        batch_size: 50,
      },
      cursor: null,
      limit: 10,
    });
    expect(page.items).toHaveLength(250);
    expect(page.nextCursor).toBeNull();
    expect(page.exhausted).toBe(true);
  });

  it("reports truncation instead of silently dropping keyless rows beyond the sync budget", async () => {
    const db = new DatabaseSync(sqlitePath);
    db.exec("create table keyless_1001 (id integer, label text); begin;");
    const insert = db.prepare("insert into keyless_1001 (id, label) values (?, ?)");
    for (let id = 1; id <= 1001; id += 1) {
      insert.run(id, `label-${id}`);
    }
    db.exec("commit");
    db.close();
    const base = {
      dsn_ref: sqliteRef,
      schema: "main",
      tables: [{ name: "keyless_1001", columns: ["id", "label"] }],
      batch_size: 100,
    };
    await expect(
      databaseSourceConnector.list({
        sourceId: 1,
        config: base,
        cursor: null,
        limit: 10,
      }),
    ).rejects.toThrow(/keyless_table_exceeds_sync_limit/);

    const tablePage = await databaseSourceConnector.list({
      sourceId: 1,
      config: { ...base, sync_mode: "table" },
      cursor: null,
      limit: 10,
    });
    const content = tablePage.items[0]!.content ?? "";
    expect(content).toContain("| 1000 | label-1000 |");
    expect(content).not.toContain("| 1001 |");
    expect(content).toContain("Truncated: row or size limit reached.");
  });

});
