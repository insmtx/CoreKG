import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDb,
  destroyDb,
  discoverMigrations,
  runMigrations,
  splitStatements,
} from "../src/index.js";

const dirs: string[] = [];

async function migrationsDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "corekg-migrations-"));
  dirs.push(dir);
  await Promise.all(Object.entries(files).map(([name, sql]) => writeFile(join(dir, name), sql)));
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("discoverMigrations", () => {
  it("sorts v3 files numerically, ignores other files and checksums contents", async () => {
    const dir = await migrationsDir({
      "v3.0_10__ten.sql": "select 10;",
      "v3.0_2__second.sql": "select 2;",
      "v3.0_1__first.sql": "select 1;",
      "legacy.sql": "select 0;",
    });

    const migrations = await discoverMigrations(dir);

    expect(migrations.map((m) => m.version)).toEqual([
      "v3.0_1__first",
      "v3.0_2__second",
      "v3.0_10__ten",
    ]);
    expect(migrations[0]?.checksum).toBe(
      createHash("sha256").update("select 1;").digest("hex"),
    );
  });
});

describe("splitStatements", () => {
  it("splits statements and keeps quoted semicolons intact", () => {
    expect(splitStatements("select 1; select 'a;b';")).toEqual(["select 1", "select 'a;b'"]);
  });

  it("keeps dollar-quoted function bodies as one statement", () => {
    const body = "create function f() returns void as $$ begin perform 1; end; $$ language plpgsql;";
    expect(splitStatements(body)).toEqual([
      "create function f() returns void as $$ begin perform 1; end; $$ language plpgsql",
    ]);
  });

  it("replaces comments with a space so tokens do not merge", () => {
    expect(splitStatements("select 1--c\nfrom t;\n/* x;y */ select 2;")).toEqual([
      "select 1 from t",
      "select 2",
    ]);
  });
});

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("runMigrations", () => {
  it("applies missing migrations once and rejects checksum drift", async () => {
    const dir = await migrationsDir({
      "v3.0_1__create.sql":
        "create table if not exists t (id int primary key); insert into t values (1);",
    });
    const db = createDb(databaseUrl as string);
    try {
      await runMigrations(db, dir);
      await runMigrations(db, dir);

      await writeFile(
        join(dir, "v3.0_1__create.sql"),
        "create table if not exists t (id bigint primary key); insert into t values (1);",
      );
      await expect(runMigrations(db, dir)).rejects.toThrow(/checksum mismatch/i);
    } finally {
      await db.schema.dropTable("t").ifExists().execute();
      await db.schema.dropTable("u").ifExists().execute();
      await db.schema.dropTable("v3_schema_migrations").ifExists().execute();
      await destroyDb(db);
    }
  });
});
