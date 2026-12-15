import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `chat_schema_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("chat schema", () => {
  let db: Db;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("creates the chat tables with their indexes", async () => {
    const tables = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = ${schema}
        and table_name in ('chat_sessions', 'chat_messages', 'chat_feedback', 'chat_favorites')
      order by table_name
    `.execute(db);
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "chat_favorites",
      "chat_feedback",
      "chat_messages",
      "chat_sessions",
    ]);

    const indexes = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where schemaname = ${schema}
        and indexname in (
          'uk_chat_sessions_public_id', 'idx_chat_sessions_owner',
          'uk_chat_messages_public_id', 'idx_chat_messages_session',
          'uk_chat_feedback_message_user', 'uk_chat_favorites_message_user'
        )
      order by indexname
    `.execute(db);
    expect(indexes.rows).toHaveLength(6);
  });

  it("declares the namespace and status checks", async () => {
    const constraints = await sql<{ conname: string }>`
      select conname from pg_constraint
      where conrelid = ${`${schema}.chat_sessions`}::regclass and contype = 'c'
      order by conname
    `.execute(db);
    expect(constraints.rows.map((row) => row.conname)).toEqual(
      expect.arrayContaining([
        "ck_chat_sessions_mode",
        "ck_chat_sessions_namespaces",
        "ck_chat_sessions_status",
      ]),
    );
  });
});
