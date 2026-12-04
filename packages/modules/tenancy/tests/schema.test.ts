import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `auth_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("auth schema", () => {
  let db: Db | undefined;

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

  it("creates auth tables and alters users", async () => {
    const tables = await sql<{ table_name: string }>`
      select table_name from information_schema.tables where table_schema = ${schema}
    `.execute(db as Db);
    expect(tables.rows.map((row) => row.table_name)).toEqual(
      expect.arrayContaining([
        "user_identifications",
        "employees",
        "departments",
        "employee_departments",
        "external_identities",
        "jwt_settings",
        "login_settings",
        "integration_settings",
        "refresh_tokens",
        "verification_codes",
        "auth_attempts",
        "pending_registrations",
        "oauth_states",
        "cli_auth_sessions",
      ]),
    );

    const columns = await sql<{ column_name: string; is_nullable: string }>`
      select column_name, is_nullable from information_schema.columns
      where table_schema = ${schema} and table_name = 'users'
    `.execute(db as Db);
    const byName = new Map(columns.rows.map((row) => [row.column_name, row.is_nullable]));
    for (const name of [
      "phone",
      "password_hash",
      "password_changed",
      "avatar_url",
      "bio",
      "last_login_at",
    ]) {
      expect(byName.has(name)).toBe(true);
    }
    expect(byName.get("org_id")).toBe("YES");
    expect(byName.get("email")).toBe("YES");

    const apiKeys = await sql<{ column_name: string }>`
      select column_name from information_schema.columns
      where table_schema = ${schema} and table_name = 'api_keys' and column_name = 'uin_id'
    `.execute(db as Db);
    expect(apiKeys.rows).toHaveLength(1);
  });
});
