import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `namespace_migration_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const migrationsDir = join(repoRoot, "database/migrations");
const NEW_MIGRATION = "v3.2_0003__expand_namespace.sql";

describe.skipIf(!url)("namespace expand migration", () => {
  let db: Db;
  let beforeDir: string;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());

    beforeDir = await mkdtemp(join(tmpdir(), "corekg-before-namespace-"));
    const names = (await readdir(migrationsDir))
      .filter((name) => name.endsWith(".sql"))
      .filter((name) => name.localeCompare(NEW_MIGRATION, "en", { numeric: true }) < 0);
    for (const name of names) {
      await copyFile(join(migrationsDir, name), join(beforeDir, name));
    }
    await runMigrations(db, beforeDir);

    await sql`
      insert into organizations (id, public_id, name) values
        (1, 'org0000000000001', 'Org A'),
        (2, 'org0000000000002', 'Org B')
    `.execute(db);
    await sql`
      insert into knowledge_workspaces (id, public_id, org_id, name) values
        (1, 'ws00000000000001', 1, 'default'),
        (2, 'ws00000000000002', 2, 'default')
    `.execute(db);
    await sql`
      insert into knowledge_spaces (id, public_id, org_id, workspace_id, name, type, status) values
        (10, 'sp00000000000010', 1, 1, 'Space A', 'team', 'active'),
        (11, 'sp00000000000011', 1, 1, 'Space B', 'team', 'active'),
        (20, 'sp00000000000020', 2, 2, 'Archived', 'team', 'archived')
    `.execute(db);
    await sql`
      insert into tag_groups (id, public_id, org_id, name) values
        (1, 'tg00000000000001', 1, 'Dept'),
        (2, 'tg00000000000002', 2, 'Dept')
    `.execute(db);
    await sql`
      insert into tags (id, public_id, org_id, group_id, name) values
        (1, 'tag0000000000001', 1, 1, 'Sales')
    `.execute(db);
    await sql`
      insert into lexicon_entries (id, public_id, org_id, kind, word) values
        (1, 'lx00000000000001', 1, 'synonym', 'car'),
        (2, 'lx00000000000002', 2, 'synonym', 'car')
    `.execute(db);
    await sql`
      insert into documents (id, public_id, org_id, space_id, title)
      values (1, 'doc0000000000001', 1, 11, 'Doc')
    `.execute(db);

    await runMigrations(db, migrationsDir);
  });

  afterAll(async () => {
    await rm(beforeDir, { recursive: true, force: true });
    await destroyDb(db);
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("backfills namespaces from spaces and scopes org-level resources", async () => {
    const namespaces = await sql<{
      id: string;
      public_id: string;
      org_id: string;
      name: string;
      status: string;
    }>`
      select id::text, public_id, org_id::text, name, status
      from namespaces order by id
    `.execute(db);
    expect(namespaces.rows).toEqual([
      { id: "10", public_id: "sp00000000000010", org_id: "1", name: "Space A", status: "active" },
      { id: "11", public_id: "sp00000000000011", org_id: "1", name: "Space B", status: "active" },
      { id: "20", public_id: "sp00000000000020", org_id: "2", name: "Archived", status: "archived" },
      {
        id: expect.any(String),
        public_id: expect.any(String),
        org_id: "2",
        name: "默认命名空间",
        status: "active",
      },
    ]);

    const groups = await sql<{ id: string; namespace_id: string }>`
      select id::text, namespace_id::text from tag_groups order by id
    `.execute(db);
    expect(groups.rows).toEqual([
      { id: "1", namespace_id: "10" },
      { id: "2", namespace_id: namespaces.rows[3]?.id },
    ]);

    const tags = await sql<{ namespace_id: string }>`
      select namespace_id::text from tags where id = 1
    `.execute(db);
    expect(tags.rows[0]?.namespace_id).toBe("10");

    const lexicon = await sql<{ id: string; namespace_id: string }>`
      select id::text, namespace_id::text from lexicon_entries order by id
    `.execute(db);
    expect(lexicon.rows).toEqual([
      { id: "1", namespace_id: "10" },
      { id: "2", namespace_id: namespaces.rows[3]?.id },
    ]);

    const document = await sql<{ namespace_id: string }>`
      select namespace_id::text from documents where id = 1
    `.execute(db);
    expect(document.rows[0]?.namespace_id).toBe("11");

    await runMigrations(db, migrationsDir);
  });
});
