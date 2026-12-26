import { sql } from "kysely";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@corekg/framework";
import type { AuthenticatedCaller } from "@corekg/shared";
import { createPostgresReadFilter } from "../src/infrastructure/postgres-read-filter.js";
import { describeDb, useTestDb } from "./support/db.js";

const user: AuthenticatedCaller = {
  orgId: 100,
  userId: 300,
  uinId: 1,
  employeeId: 1,
};

const filter = createPostgresReadFilter();

describe("read filter sql", () => {
  const db = createDb("postgres://corekg:123456@127.0.0.1:1/corekg_v3");

  it("refers to the alias by identifier, never by string concatenation", () => {
    const compiled = sql`select ${filter.readableSql("entity", user, "e")} as ok`.compile(db).sql;
    expect(compiled).toContain('"e".org_id');
    expect(compiled).toContain('"e".visibility');
    expect(compiled).not.toContain("e.org_id");
    expect(filter.readableSql("entity", user, "r")).not.toBe(
      filter.readableSql("entity", user, "e"),
    );
  });

  it("omits the key scope when the caller is a user", () => {
    const compiled = sql`select ${filter.readableSql("entity", user, "e")} as ok`.compile(db).sql;
    expect(compiled).not.toContain("api_key_scopes");
  });

  it("expands ACL subjects to department chain and company", () => {
    const compiled = sql`select ${filter.readableSql("document", user, "r")} as ok`.compile(db).sql;
    expect(compiled).toContain("dept_tree");
    expect(compiled).toContain("subject_type = 'department'");
    expect(compiled).toContain("subject_type = 'company'");
    expect(compiled).toContain("employee_departments");
  });

  it("adds the key scope when the caller is an api key", () => {
    const compiled = sql`select ${filter.readableSql(
      "entity",
      { ...user, apiKeyId: 400 },
      "e",
    )} as ok`.compile(db).sql;
    expect(compiled).toContain("api_key_scopes");
  });

  it("never grants anchors by visibility: no visibility clause in anchor SQL", () => {
    const compiled = sql`select ${filter.readableAnchorSql("evidence", user, "e")} as ok`.compile(db).sql;
    expect(compiled).not.toContain("visibility");
    expect(compiled).toContain('"e".org_id');
  });
});

const entity = (id: number, namespaceId: number, visibility: string, orgId = 100) =>
  sql`(${id}::bigint, ${orgId}::bigint, ${namespaceId}::bigint, ${visibility}::text)`;

describeDb("read filter semantics", () => {
  const db = useTestDb();

  beforeAll(async () => {
    await sql`
      insert into organizations (id, public_id, name) values
        (100, 'org000000100', 'org 100')
    `.execute(db());
    await sql`insert into users (id, public_id, org_id, email) values
      (300, 'usr000000300', 100, 'reader@example.com'),
      (301, 'usr000000301', 100, 'role@example.com')
    `.execute(db());
    await sql`insert into namespaces (id, public_id, org_id, name)
      values (200, 'spc000000200', 100, 'namespace 200')`.execute(db());
    await sql`insert into api_keys (id, public_id, org_id, name, key_prefix, key_hash)
      values (400, 'key000000400', 100, 'key', 'k', 'hash')`.execute(db());
    await sql`insert into api_key_scopes (key_id, namespace_id, action)
      values (400, 200, 'read')`.execute(db());

    await sql`insert into roles (id, public_id, org_id, name)
      values (500, 'rol000000500', 100, 'reader')`.execute(db());
    await sql`insert into role_permissions (role_id, action, resource_type)
      values (500, 'read', 'entity'), (500, 'read', 'evidence')`.execute(db());
    await sql`insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
      values ('rb0000000005', 100, 0, 'user', 301, 500)`.execute(db());

    await sql`insert into resource_acl
      (public_id, org_id, namespace_id, resource_type, resource_id, subject_type, subject_id, action, effect, expires_at)
      values
        ('acl000000003', 100, 200, 'entity', 3, 'user', 300, 'read', 'allow', null),
        ('acl000000004', 100, 200, 'entity', 4, 'user', 300, 'read', 'deny', null),
        ('acl000000005', 100, 200, 'entity', 5, 'user', 300, 'read', 'allow', now() - interval '1 day'),
        ('acl000000006', 100, 200, 'relation', 6, 'user', 300, 'read', 'allow', null),
        ('acl000000007', 100, 200, 'evidence', 8, 'user', 300, 'read', 'allow', null),
        ('acl000000008', 100, 200, 'evidence', 9, 'user', 300, 'read', 'deny', null),
        ('acl000000009', 100, 200, 'evidence', 10, 'user', 301, 'read', 'deny', null)
    `.execute(db());
  });

  const rowVisibility = async (
    caller: AuthenticatedCaller,
    resourceType: "entity" | "relation",
  ): Promise<Map<number, boolean>> => {
    const result = await sql<{ id: string; ok: boolean }>`
      select e.id, ${filter.readableSql(resourceType, caller, "e")} as ok
      from (values
        ${entity(1, 200, "space")},
        ${entity(2, 200, "restricted")},
        ${entity(3, 200, "restricted")},
        ${entity(4, 200, "space")},
        ${entity(5, 200, "restricted")},
        ${entity(6, 200, "restricted")},
        ${entity(7, 201, "space")}
      ) as e(id, org_id, namespace_id, visibility)
      order by e.id
    `.execute(db());
    return new Map(result.rows.map((row) => [Number(row.id), row.ok]));
  };

  it("shows space visibility and hides unauthorized, denied and expired rows", async () => {
    const visible = await rowVisibility(user, "entity");
    expect(visible.get(1)).toBe(true);
    expect(visible.get(2)).toBe(false);
    expect(visible.get(3)).toBe(true);
    expect(visible.get(4)).toBe(false);
    expect(visible.get(5)).toBe(false);
    expect(visible.get(6)).toBe(false);
  });

  it("lets a role grant read on a restricted row", async () => {
    const visible = await rowVisibility({ ...user, userId: 301 }, "entity");
    expect(visible.get(2)).toBe(true);
  });

  it("keeps another org invisible even when the row is space-visible", async () => {
    const visible = await rowVisibility({ ...user, orgId: 101 }, "entity");
    expect(visible.get(1)).toBe(false);
  });

  it("requires an api key scope for the row's space", async () => {
    const key = await rowVisibility({ ...user, apiKeyId: 400 }, "entity");
    expect(key.get(1)).toBe(true);
    expect(key.get(7)).toBe(false);
  });

  it("applies the same condition to relation rows", async () => {
    const visible = await rowVisibility(user, "relation");
    expect(visible.get(6)).toBe(true);
    expect(visible.get(1)).toBe(true);
    expect(visible.get(2)).toBe(false);
  });

  const anchorVisibility = async (caller: AuthenticatedCaller): Promise<Map<number, boolean>> => {
    const result = await sql<{ id: string; ok: boolean }>`
      select e.id, ${filter.readableAnchorSql("evidence", caller, "e")} as ok
      from (values
        (1::bigint, 100::bigint, 200::bigint),
        (8::bigint, 100::bigint, 200::bigint),
        (9::bigint, 100::bigint, 200::bigint),
        (10::bigint, 100::bigint, 200::bigint)
      ) as e(id, org_id, namespace_id)
      order by e.id
    `.execute(db());
    return new Map(result.rows.map((row) => [Number(row.id), row.ok]));
  };

  it("anchor rows are default-deny without an explicit allow or role", async () => {
    const visible = await anchorVisibility(user);
    expect(visible.get(1)).toBe(false);
    expect(visible.get(8)).toBe(true);
    expect(visible.get(9)).toBe(false);
  });

  it("a role grants anchor read, but an explicit deny still wins", async () => {
    const visible = await anchorVisibility({ ...user, userId: 301 });
    expect(visible.get(1)).toBe(true);
    expect(visible.get(10)).toBe(false);
  });
});
