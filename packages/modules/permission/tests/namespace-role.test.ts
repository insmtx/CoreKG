import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createId, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { satisfiesReviewerRole } from "../src/application/namespace-role.js";
import { PermissionService } from "../src/application/permission-service.js";
import { PostgresPermissionRepository } from "../src/infrastructure/postgres-permission.repository.js";
import { createNamespaceRolePort } from "../src/module.js";

describe("satisfiesReviewerRole", () => {
  it("owner satisfies manager and owner requirements", () => {
    expect(satisfiesReviewerRole(["owner"], "manager")).toBe(true);
    expect(satisfiesReviewerRole(["owner"], "owner")).toBe(true);
  });

  it("manager satisfies manager only", () => {
    expect(satisfiesReviewerRole(["manager"], "manager")).toBe(true);
    expect(satisfiesReviewerRole(["manager"], "owner")).toBe(false);
  });

  it("other roles and empty bindings never satisfy", () => {
    expect(satisfiesReviewerRole(["viewer"], "manager")).toBe(false);
    expect(satisfiesReviewerRole(["editor", "viewer"], "manager")).toBe(false);
    expect(satisfiesReviewerRole([], "manager")).toBe(false);
    expect(satisfiesReviewerRole([], "owner")).toBe(false);
  });

  it("mixed bindings take the highest role", () => {
    expect(satisfiesReviewerRole(["viewer", "owner"], "owner")).toBe(true);
    expect(satisfiesReviewerRole(["viewer", "manager"], "owner")).toBe(false);
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `nsrole_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("NamespaceRolePort.roleNames (real PG)", () => {
  let db: Db;
  let orgId: number;
  let nsA: number;
  let nsB: number;
  let userId: number;
  let otherUserId: number;
  let apiKeyId: number;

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
    const namespaces = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha'), (${createId()}, ${orgId}, 'beta')
      returning id
    `.execute(db);
    nsA = Number(namespaces.rows[0]!.id);
    nsB = Number(namespaces.rows[1]!.id);
    const users = await sql<{ id: string }>`
      insert into users (public_id, email)
      values (${createId()}, 'a@example.com'), (${createId()}, 'b@example.com')
      returning id
    `.execute(db);
    userId = Number(users.rows[0]!.id);
    otherUserId = Number(users.rows[1]!.id);
    const apiKey = await sql<{ id: string }>`
      insert into api_keys (public_id, org_id, name, key_prefix, key_hash)
      values (${createId()}, ${orgId}, 'test', 'ke_v3_test', 'hash') returning id
    `.execute(db);
    apiKeyId = Number(apiKey.rows[0]!.id);

    await new PermissionService(new PostgresPermissionRepository(db)).seed();
  });

  afterAll(async () => {
    if (db !== undefined) await destroyDb(db);
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function roleId(name: string): Promise<number> {
    const result = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = ${name}
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  async function bind(
    namespaceId: number,
    subjectType: string,
    subjectId: number,
    role: string,
  ): Promise<void> {
    await sql`
      insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
      values (${createId()}, ${orgId}, ${namespaceId}, ${subjectType}, ${subjectId}, ${await roleId(role)})
    `.execute(db);
  }

  it("unbound subjects and foreign namespaces yield no roles", async () => {
    const port = createNamespaceRolePort(db);
    expect(
      await port.roleNames({ orgId, namespaceId: nsB, subjectType: "user", subjectId: userId }),
    ).toEqual([]);
    expect(
      await port.roleNames({ orgId: orgId + 999, namespaceId: nsA, subjectType: "user", subjectId: userId }),
    ).toEqual([]);
  });

  it("returns namespace-bound role names for a user", async () => {
    await bind(nsA, "user", userId, "manager");
    const port = createNamespaceRolePort(db);
    const names = await port.roleNames({ orgId, namespaceId: nsA, subjectType: "user", subjectId: userId });
    expect(names).toContain("manager");
  });

  it("org-level (namespace 0) bindings count in every namespace", async () => {
    await bind(0, "user", otherUserId, "owner");
    const port = createNamespaceRolePort(db);
    expect(
      await port.roleNames({ orgId, namespaceId: nsA, subjectType: "user", subjectId: otherUserId }),
    ).toContain("owner");
    expect(
      await port.roleNames({ orgId, namespaceId: nsB, subjectType: "user", subjectId: otherUserId }),
    ).toContain("owner");
  });

  it("company subject bindings expand to every member", async () => {
    await bind(nsB, "company", orgId, "viewer");
    const port = createNamespaceRolePort(db);
    const names = await port.roleNames({ orgId, namespaceId: nsB, subjectType: "user", subjectId: userId });
    expect(names).toContain("viewer");
    // The company binding is scoped to nsB, not nsA.
    expect(names).not.toContain("manager");
  });

  it("api_key subjects resolve their own bindings", async () => {
    await bind(nsA, "api_key", apiKeyId, "manager");
    const port = createNamespaceRolePort(db);
    const names = await port.roleNames({ orgId, namespaceId: nsA, subjectType: "api_key", subjectId: apiKeyId });
    expect(names).toContain("manager");
  });
});
