import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createDb, destroyDb, runMigrations } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const migrationsDir = join(import.meta.dirname, "../../../../database/migrations");
const schema = `pipeline_migrations_${randomBytes(4).toString("hex")}`;

describe.skipIf(!url)("pipeline migrations", () => {
  it("creates tables", { timeout: 30_000 }, async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    const db = createDb(scoped.toString());
    try {
      await runMigrations(db, migrationsDir);
      const tables = await sql<{ table_name: string }>`
        select table_name from information_schema.tables
        where table_schema = ${schema}
          and table_name in ('processing_profiles','pipeline_runs','pipeline_steps')
      `.execute(db);
      expect(tables.rows).toHaveLength(3);
      const column = await sql<{ column_name: string; column_default: string }>`
        select column_name, column_default from information_schema.columns
        where table_schema = ${schema} and table_name = 'document_versions'
          and column_name = 'profile_version'
      `.execute(db);
      expect(column.rows).toHaveLength(1);
    } finally {
      await destroyDb(db);
      const root = createDb(url as string);
      await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
      await destroyDb(root);
    }
  });
});
