import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `semantic_test_${randomBytes(4).toString("hex")}`;

/** Integration suites skip unless a real PostgreSQL is provided. */
export function describeDb(name: string, suite: () => void): void {
  if (url === undefined) {
    describe.skip(name, suite);
    return;
  }
  describe(name, suite);
}

/**
 * Opens one db handle per test file in a random schema and applies every
 * migration there. Parallel files never share tables, so migrations cannot
 * collide.
 */
export function useTestDb(): () => Db {
  let db: Db | undefined;

  beforeAll(async () => {
    if (url === undefined) return;
    const admin = createDb(url);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url);
    // `,public` keeps extension types (pgvector) resolvable, as in memory tests.
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(import.meta.dirname, "../../../../../database/migrations"));
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    if (url === undefined) return;
    const admin = createDb(url);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  return () => {
    if (db === undefined) {
      throw new Error("TEST_DATABASE_URL is not set");
    }
    return db;
  };
}
