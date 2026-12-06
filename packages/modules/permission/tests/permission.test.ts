import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createId, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { PermissionService } from "../src/application/permission-service.js";
import { PostgresPermissionRepository } from "../src/infrastructure/postgres-permission.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `perm_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("permission", () => {
  let db: Db;
  let service: PermissionService;
  let orgId: number;
  let spaceA: number;
  let spaceB: number;
  let userId: number;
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
    orgId = Number(org.rows[0]?.id);

    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'default') returning id
    `.execute(db);
    const workspaceId = Number(workspace.rows[0]?.id);

    const spaces = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${createId()}, ${orgId}, ${workspaceId}, 'alpha'),
             (${createId()}, ${orgId}, ${workspaceId}, 'beta')
      returning id
    `.execute(db);
    spaceA = Number(spaces.rows[0]?.id);
    spaceB = Number(spaces.rows[1]?.id);

    const user = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'a@example.com') returning id
    `.execute(db);
    userId = Number(user.rows[0]?.id);

    const apiKey = await sql<{ id: string }>`
      insert into api_keys (public_id, org_id, name, key_prefix, key_hash)
      values (${createId()}, ${orgId}, 'test', 'ke_v3_test', 'hash')
      returning id
    `.execute(db);
    apiKeyId = Number(apiKey.rows[0]?.id);

    service = new PermissionService(new PostgresPermissionRepository(db));
    await service.seed();

    await bind(spaceA, "user", userId, "viewer");
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function roleId(name: string): Promise<number> {
    const result = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = ${name}
    `.execute(db);
    return Number(result.rows[0]?.id);
  }

  async function bind(spaceId: number, subjectType: string, subjectId: number, role: string) {
    await sql`
      insert into role_bindings (public_id, org_id, space_id, subject_type, subject_id, role_id)
      values (${createId()}, ${orgId}, ${spaceId}, ${subjectType}, ${subjectId}, ${await roleId(role)})
      on conflict do nothing
    `.execute(db);
  }

  async function acl(
    resourceId: number,
    effect: "allow" | "deny",
    subjectType: string,
    subjectId: number,
    action: string,
  ) {
    await sql`
      insert into resource_acl
        (public_id, org_id, space_id, resource_type, resource_id, subject_type, subject_id, action, effect)
      values
        (${createId()}, ${orgId}, ${spaceA}, 'document', ${resourceId}, ${subjectType}, ${subjectId}, ${action}, ${effect})
    `.execute(db);
  }

  it("denies when no rule matches", async () => {
    const nobody = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'nobody@example.com') returning id
    `.execute(db);
    const decision = await service.check({
      subject: { type: "user", id: Number(nobody.rows[0]?.id), orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 999, spaceId: spaceA },
      action: "read",
    });
    expect(decision).toMatchObject({ allowed: false, reason: "no_matching_rule" });
  });

  it("grants read through the viewer role and denies write", async () => {
    const read = await service.check({
      subject: { type: "user", id: userId, orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 1, spaceId: spaceA },
      action: "read",
    });
    expect(read).toMatchObject({ allowed: true, reason: "role_allow" });

    const spaceRead = await service.check({
      subject: { type: "user", id: userId, orgId, spaceIds: [spaceA] },
      resource: { type: "space", id: spaceA, spaceId: spaceA },
      action: "read",
    });
    expect(spaceRead).toMatchObject({ allowed: true, reason: "role_allow" });

    const write = await service.check({
      subject: { type: "user", id: userId, orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 1, spaceId: spaceA },
      action: "write",
    });
    expect(write).toMatchObject({ allowed: false, reason: "no_matching_rule" });
  });

  it("treats the owner wildcard role as reachable for every action", async () => {
    const owner = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'owner@example.com') returning id
    `.execute(db);
    const ownerId = Number(owner.rows[0]?.id);
    await bind(0, "user", ownerId, "owner");

    const spaceIds = await service.reachableSpaceIds({
      orgId,
      subjectType: "user",
      subjectId: ownerId,
      action: "write",
    });
    expect(spaceIds.sort()).toEqual([spaceA, spaceB].sort());

    const decision = await service.check({
      subject: { type: "user", id: ownerId, orgId, spaceIds },
      resource: { type: "document", id: 1, spaceId: spaceA },
      action: "write",
    });
    expect(decision).toMatchObject({ allowed: true, reason: "role_allow" });
  });

  it("lets an explicit deny override a role allow", async () => {
    await acl(2, "deny", "user", userId, "read");
    const decision = await service.check({
      subject: { type: "user", id: userId, orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 2, spaceId: spaceA },
      action: "read",
    });
    expect(decision).toMatchObject({ allowed: false, reason: "explicit_deny" });
  });

  it("lets an explicit allow grant a non-member", async () => {
    const outsider = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'b@example.com') returning id
    `.execute(db);
    const outsiderId = Number(outsider.rows[0]?.id);
    await acl(3, "allow", "user", outsiderId, "read");

    const decision = await service.check({
      subject: { type: "user", id: outsiderId, orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 3, spaceId: spaceA },
      action: "read",
    });
    expect(decision).toMatchObject({ allowed: true, reason: "explicit_allow" });
  });

  it("denies cross-space reads even with a role in another space", async () => {
    const decision = await service.check({
      subject: { type: "user", id: userId, orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 1, spaceId: spaceB },
      action: "read",
    });
    expect(decision).toMatchObject({ allowed: false, reason: "cross_space" });
  });

  it("requires an api key scope before any other rule", async () => {
    const denied = await service.check({
      subject: { type: "api_key", id: apiKeyId, orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 1, spaceId: spaceA },
      action: "read",
    });
    expect(denied).toMatchObject({ allowed: false, reason: "api_key_scope" });

    await sql`
      insert into api_key_scopes (key_id, space_id, action)
      values (${apiKeyId}, ${spaceA}, 'read')
    `.execute(db);
    await bind(spaceA, "api_key", apiKeyId, "viewer");

    const allowed = await service.check({
      subject: { type: "api_key", id: apiKeyId, orgId, spaceIds: [spaceA] },
      resource: { type: "document", id: 1, spaceId: spaceA },
      action: "read",
    });
    expect(allowed).toMatchObject({ allowed: true, reason: "role_allow" });
  });

  it("returns only reachable spaces and the explicitly allowed resource ids", async () => {
    await acl(10, "allow", "user", userId, "read");
    await acl(12, "deny", "user", userId, "read");

    const visible = await service.visibleIds({
      subject: { type: "user", id: userId, orgId, spaceIds: [spaceA, spaceB] },
      spaceIds: [spaceA, spaceB],
      action: "read",
      resourceType: "document",
    });
    expect(visible.spaceIds).toEqual([spaceA]);
    expect(visible.resourceIds).toEqual([10]);
    expect(visible.truncated).toBe(false);
  });

  it("lets any org member read a company-scope space but not write it", async () => {
    const member = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'member@example.com') returning id
    `.execute(db);
    const memberId = Number(member.rows[0]?.id);
    await sql`update knowledge_spaces set public_scope = 'company' where id = ${spaceB}`.execute(db);

    const reachable = await service.reachableSpaceIds({
      orgId,
      subjectType: "user",
      subjectId: memberId,
      action: "read",
    });
    expect(reachable).toContain(spaceB);
    expect(reachable).not.toContain(spaceA);

    const read = await service.check({
      subject: { type: "user", id: memberId, orgId, spaceIds: reachable },
      resource: { type: "space", id: spaceB, spaceId: spaceB },
      action: "read",
    });
    expect(read).toMatchObject({ allowed: true, reason: "space_company_scope" });

    const write = await service.check({
      subject: { type: "user", id: memberId, orgId, spaceIds: reachable },
      resource: { type: "space", id: spaceB, spaceId: spaceB },
      action: "write",
    });
    expect(write.allowed).toBe(false);
  });

  it("keeps an explicit deny above company scope", async () => {
    const member = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'denied@example.com') returning id
    `.execute(db);
    const memberId = Number(member.rows[0]?.id);
    await sql`update knowledge_spaces set public_scope = 'company' where id = ${spaceB}`.execute(db);
    await sql`
      insert into resource_acl
        (public_id, org_id, space_id, resource_type, resource_id, subject_type, subject_id, action, effect)
      values
        (${createId()}, ${orgId}, ${spaceB}, 'space', ${spaceB}, 'user', ${memberId}, 'read', 'deny')
    `.execute(db);

    const decision = await service.check({
      subject: { type: "user", id: memberId, orgId, spaceIds: [spaceB] },
      resource: { type: "space", id: spaceB, spaceId: spaceB },
      action: "read",
    });
    expect(decision).toMatchObject({ allowed: false, reason: "explicit_deny" });
  });
});
