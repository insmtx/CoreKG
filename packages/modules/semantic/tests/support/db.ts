import { join } from "node:path";
import { afterAll, beforeAll, describe } from "vitest";
import { createDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;

/** Integration suites skip unless a real PostgreSQL is provided. */
export function describeDb(name: string, suite: () => void): void {
  if (url === undefined) {
    describe.skip(name, suite);
    return;
  }
  describe(name, suite);
}

/**
 * Opens one db handle per test file and applies every migration in
 * `database/migrations`. Tests create their own random fixtures, so parallel
 * files never collide.
 */
export function useTestDb(): () => Db {
  let db: Db | undefined;

  beforeAll(async () => {
    if (url === undefined) return;
    db = createDb(url);
    await runMigrations(db, join(import.meta.dirname, "../../../../../database/migrations"));
  });

  afterAll(async () => {
    if (db !== undefined) {
      await db.destroy();
    }
  });

  return () => {
    if (db === undefined) {
      throw new Error("TEST_DATABASE_URL is not set");
    }
    return db;
  };
}
