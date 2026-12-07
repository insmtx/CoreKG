import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createId, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { createMemberDirectory } from "../src/member-directory.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `memberdir_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("member directory", () => {
  let db: Db;
  let orgId: number;
  let userId: number;
  const employeePublicId = "emp_abcdefgh";

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const user = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'member@example.com') returning id
    `.execute(db);
    userId = Number(user.rows[0]!.id);
    const uin = await sql<{ id: string }>`
      insert into user_identifications (public_id, user_id, org_id, subject_type, issuer, name)
      values (${createId()}, ${userId}, ${orgId}, 'company', 'corekg', 'Member') returning id
    `.execute(db);
    await sql`
      insert into employees (public_id, org_id, user_id, uin_id)
      values (${employeePublicId}, ${orgId}, ${userId}, ${Number(uin.rows[0]!.id)})
    `.execute(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("maps member public ids and user ids both ways", async () => {
    const directory = createMemberDirectory(db);

    const byPublicId = await directory.userIdsByPublicIds(orgId, [employeePublicId, "emp_missing"]);
    expect(byPublicId.get(employeePublicId)).toBe(userId);
    expect(byPublicId.has("emp_missing")).toBe(false);

    const byUserId = await directory.publicIdsByUserIds(orgId, [userId, userId + 9999]);
    expect(byUserId.get(userId)).toBe(employeePublicId);
    expect(byUserId.has(userId + 9999)).toBe(false);
  });

  it("does not leak members from another org", async () => {
    const other = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Other') returning id
    `.execute(db);
    const directory = createMemberDirectory(db);
    const ids = await directory.userIdsByPublicIds(Number(other.rows[0]!.id), [employeePublicId]);
    expect(ids.size).toBe(0);
  });
});
