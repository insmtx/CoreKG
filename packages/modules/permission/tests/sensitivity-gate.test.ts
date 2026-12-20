import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId } from "@corekg/framework";
import {
  createPermissionService,
  createSensitivityGate,
  SENSITIVITY_LEVELS,
  type AuthorizerPrincipal,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

describeDb("sensitivity gate", () => {
  const db = useTestDb();

  async function fixture() {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const other = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Other') returning id
    `.execute(db());
    const otherOrgId = Number(other.rows[0]?.id);

    const namespaces = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha'), (${createId()}, ${otherOrgId}, 'foreign')
      returning id
    `.execute(db());
    const namespaceId = Number(namespaces.rows[0]?.id);
    const foreignNamespaceId = Number(namespaces.rows[1]?.id);

    const names = ["reader", "manager", "admin", "outsider"];
    const users = await sql<{ id: string; name: string }>`
      insert into users (public_id, email)
      values ${sql.join(
        names.map(
          (name) => sql`(${createId()}, ${`${name}-${createId()}@example.com`})`,
        ),
        sql`, `,
      )}
      returning id, split_part(email, '@', 1) as name
    `.execute(db());
    const byName = new Map(
      users.rows.map((row) => [row.name.split("-")[0]!, Number(row.id)]),
    );

    const permission = createPermissionService(db());
    await permission.seed();

    async function bind(userId: number, role: string): Promise<void> {
      const found = await sql<{ id: string }>`
        select id from roles where org_id = ${orgId} and name = ${role}
      `.execute(db());
      await sql`
        insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
        values (${createId()}, ${orgId}, ${namespaceId}, 'user', ${userId}, ${Number(found.rows[0]?.id)})
        on conflict do nothing
      `.execute(db());
    }
    const readerId = byName.get("reader")!;
    const managerId = byName.get("manager")!;
    const adminId = byName.get("admin")!;
    await bind(readerId, "viewer");
    await bind(managerId, "manager");
    await bind(adminId, "owner");

    const principal = (userId: number, sysRole?: string): AuthorizerPrincipal =>
      sysRole === undefined
        ? { kind: "user", userId, orgId }
        : { kind: "user", userId, orgId, sysRole };

    async function fileAcl(
      resourceId: number,
      userId: number,
      effect: "allow" | "deny",
    ): Promise<void> {
      await sql`
        insert into resource_acl
          (public_id, org_id, namespace_id, resource_type, resource_id, subject_type, subject_id, action, effect)
        values
          (${createId()}, ${orgId}, ${namespaceId}, 'file', ${resourceId}, 'user', ${userId}, 'read', ${effect})
        on conflict (resource_type, resource_id, subject_type, subject_id, action)
        do update set effect = excluded.effect
      `.execute(db());
    }

    return {
      orgId,
      namespaceId,
      foreignNamespaceId,
      reader: principal(readerId),
      manager: principal(managerId),
      admin: principal(adminId, "sys_admin"),
      outsider: principal(byName.get("outsider")!),
      permission,
      fileAcl,
      gate: createSensitivityGate(permission),
    };
  }

  it("exposes the fixed level ladder", () => {
    expect(SENSITIVITY_LEVELS).toEqual([
      "public",
      "internal",
      "confidential",
      "restricted",
    ]);
  });

  it("gives a plain reader only public/internal", async () => {
    const { gate, reader, namespaceId } = await fixture();
    const scope = await gate.readScope({ principal: reader, namespaceId, action: "read" });
    expect(scope.levels).toEqual(["public", "internal"]);
    expect(scope.restrictedAllowIds).toEqual([]);
  });

  it("grants confidential to a namespace writer", async () => {
    const { gate, manager, namespaceId } = await fixture();
    const scope = await gate.readScope({ principal: manager, namespaceId, action: "read" });
    expect(scope.levels).toEqual(["public", "internal", "confidential"]);
  });

  it("grants restricted to sys_admin without id lists", async () => {
    const { gate, admin, namespaceId } = await fixture();
    const scope = await gate.readScope({ principal: admin, namespaceId, action: "read" });
    expect(scope.levels).toEqual([
      "public",
      "internal",
      "confidential",
      "restricted",
    ]);
    expect(scope.restrictedAllowIds).toEqual([]);
  });

  it("keeps sys_admin out of restricted when the namespace is unreachable", async () => {
    const { gate, admin, foreignNamespaceId } = await fixture();
    await expect(
      gate.readScope({ principal: admin, namespaceId: foreignNamespaceId, action: "read" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("returns explicit file allows minus denies for a non-admin", async () => {
    const { gate, reader, namespaceId, fileAcl } = await fixture();
    await fileAcl(101, reader.userId, "allow");
    await fileAcl(102, reader.userId, "allow");
    await fileAcl(102, reader.userId, "deny"); // deny overrides allow
    await fileAcl(103, reader.userId, "deny");

    const scope = await gate.readScope({ principal: reader, namespaceId, action: "read" });
    expect(scope.levels).toEqual(["public", "internal"]);
    expect(scope.restrictedAllowIds).toEqual([101]);
  });

  it("403s an unreachable namespace or a write scope without write", async () => {
    const { gate, reader, outsider, namespaceId, foreignNamespaceId } = await fixture();
    await expect(
      gate.readScope({ principal: outsider, namespaceId, action: "read" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      gate.readScope({ principal: reader, namespaceId: foreignNamespaceId, action: "read" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      gate.readScope({ principal: reader, namespaceId, action: "write" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("requireRead gates each level by its rule", async () => {
    const { gate, reader, manager, admin, outsider, namespaceId, fileAcl } = await fixture();
    await fileAcl(201, reader.userId, "allow");
    await fileAcl(202, reader.userId, "allow");
    await fileAcl(202, reader.userId, "deny");

    await expect(
      gate.requireRead({ principal: reader, namespaceId, sensitivity: "public", resourceType: "file", resourceId: 1 }),
    ).resolves.toBeUndefined();
    await expect(
      gate.requireRead({ principal: reader, namespaceId, sensitivity: "internal", resourceType: "file", resourceId: 1 }),
    ).resolves.toBeUndefined();
    await expect(
      gate.requireRead({ principal: reader, namespaceId, sensitivity: "confidential", resourceType: "file", resourceId: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      gate.requireRead({ principal: manager, namespaceId, sensitivity: "confidential", resourceType: "file", resourceId: 1 }),
    ).resolves.toBeUndefined();
    await expect(
      gate.requireRead({ principal: admin, namespaceId, sensitivity: "restricted", resourceType: "file" }),
    ).resolves.toBeUndefined();
    await expect(
      gate.requireRead({ principal: outsider, namespaceId, sensitivity: "public", resourceType: "file", resourceId: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    // restricted for a non-admin: needs an id, an explicit allow, and no deny
    await expect(
      gate.requireRead({ principal: reader, namespaceId, sensitivity: "restricted", resourceType: "file" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      gate.requireRead({ principal: reader, namespaceId, sensitivity: "restricted", resourceType: "file", resourceId: 999 }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      gate.requireRead({ principal: reader, namespaceId, sensitivity: "restricted", resourceType: "file", resourceId: 202 }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      gate.requireRead({ principal: reader, namespaceId, sensitivity: "restricted", resourceType: "file", resourceId: 201 }),
    ).resolves.toBeUndefined();
  });

  it("explicitAllowResourceIds subtracts denies", async () => {
    const { permission, reader, namespaceId, fileAcl } = await fixture();
    await fileAcl(301, reader.userId, "allow");
    await fileAcl(302, reader.userId, "allow");
    await fileAcl(302, reader.userId, "deny");

    const ids = await permission.explicitAllowResourceIds({
      subject: { type: "user", id: reader.userId, orgId: reader.orgId, namespaceIds: [namespaceId] },
      namespaceIds: [namespaceId],
      action: "read",
      resourceType: "file",
    });
    expect(ids).toEqual([301]);
  });
});
