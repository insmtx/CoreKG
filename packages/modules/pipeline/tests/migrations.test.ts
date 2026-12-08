import { join } from "node:path";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("pipeline migrations", () => {
  it("creates tables", async () => {
    const db = createDb(url!);
    try {
      await runMigrations(db, join(repoRoot, "database/migrations"));
      const rows = await sql<{ table_name: string }>`
        select table_name from information_schema.tables
        where table_schema='public' and table_name in ('processing_profiles','pipeline_runs','pipeline_steps')
      `.execute(db);
      expect(rows.rows).toHaveLength(3);

      const column = await sql<{ column_name: string }>`
        select column_name from information_schema.columns
        where table_schema='public' and table_name='document_versions' and column_name='profile_version'
      `.execute(db);
      expect(column.rows).toHaveLength(1);
    } finally {
      await destroyDb(db);
    }
  });
});
