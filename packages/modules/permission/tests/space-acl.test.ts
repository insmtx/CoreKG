import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId } from "@corekg/framework";
import { PermissionService } from "../src/application/permission-service.js";
import { SpaceAclService } from "../src/application/space-acl-service.js";
import { PostgresPermissionRepository } from "../src/infrastructure/postgres-permission.repository.js";
import { describeDb, useTestDb } from "./support/db.js";

describeDb("space acl", () => {
  const db = useTestDb();

  async function fixture() {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const space = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha') returning id
    `.execute(db());
    const owner = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, ${'owner-' + createId() + '@example.com'}) returning id
    `.execute(db());
    const member = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, ${'member-' + createId() + '@example.com'}) returning id
    `.execute(db());
    const repo = new PostgresPermissionRepository(db());
    const permission = new PermissionService(repo);
    await permission.seed();
    const service = new SpaceAclService(permission, repo);
    return {
      orgId,
      namespaceId: Number(space.rows[0]?.id),
      ownerId: Number(owner.rows[0]?.id),
      memberId: Number(member.rows[0]?.id),
      service,
    };
  }

  it("binds the creator as manager so the new space stays visible", async () => {
    const { orgId, namespaceId, ownerId, service } = await fixture();
    await service.bindCreator({ orgId, namespaceId, userId: ownerId });

    expect(await service.visibleSpaceIds({ orgId, actor: { kind: "user", userId: ownerId } })).toContain(namespaceId);
    expect(await service.writableSpaceIds({ orgId, actor: { kind: "user", userId: ownerId } })).toContain(namespaceId);
  });

  it("round-trips manager and viewer roles and scope", async () => {
    const { orgId, namespaceId, ownerId, memberId, service } = await fixture();
    await service.bindCreator({ orgId, namespaceId, userId: ownerId });

    await service.write({
      orgId,
      namespaceId,
      actor: { kind: "user", userId: ownerId },
      scope: "custom",
      managerUserIds: [ownerId],
      viewerUserIds: [memberId],
    });

    expect(await service.read({ orgId, namespaceId })).toEqual({
      scope: "custom",
      managerUserIds: [ownerId],
      viewerUserIds: [memberId],
    });
    expect(await service.visibleSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).toContain(namespaceId);
    expect(await service.writableSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).not.toContain(namespaceId);
  });

  it("refuses acl writes from a viewer and from an unbound member", async () => {
    const { orgId, namespaceId, ownerId, memberId, service } = await fixture();
    await service.bindCreator({ orgId, namespaceId, userId: ownerId });
    await service.write({
      orgId,
      namespaceId,
      actor: { kind: "user", userId: ownerId },
      scope: "custom",
      managerUserIds: [ownerId],
      viewerUserIds: [memberId],
    });

    for (const userId of [memberId, ownerId + 9999]) {
      await expect(
        service.write({
          orgId,
          namespaceId,
          actor: { kind: "user", userId },
          scope: "company",
          managerUserIds: [userId],
          viewerUserIds: [],
        }),
      ).rejects.toMatchObject({ status: 403 });
    }
  });

  it("makes a company-scope space readable by any org member but not writable", async () => {
    const { orgId, namespaceId, ownerId, memberId, service } = await fixture();
    await service.bindCreator({ orgId, namespaceId, userId: ownerId });
    await service.write({
      orgId,
      namespaceId,
      actor: { kind: "user", userId: ownerId },
      scope: "company",
      managerUserIds: [ownerId],
      viewerUserIds: [],
    });

    expect(await service.visibleSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).toContain(namespaceId);
    expect(await service.writableSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).not.toContain(namespaceId);
  });
});

describeDb("space acl inside a caller transaction", () => {
  const db = useTestDb();

  it("reuses the outer transaction instead of nesting one", async () => {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const space = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha') returning id
    `.execute(db());
    const owner = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, ${'owner-' + createId() + '@example.com'}) returning id
    `.execute(db());
    const namespaceId = Number(space.rows[0]?.id);
    const ownerId = Number(owner.rows[0]?.id);
    await new PermissionService(new PostgresPermissionRepository(db())).seed();

    await db().transaction().execute(async (trx) => {
      await new PostgresPermissionRepository(trx).setSpaceAccess(orgId, namespaceId, {
        scope: "company",
        managerUserIds: [ownerId],
        viewerUserIds: [],
      });
    });

    const repo = new PostgresPermissionRepository(db());
    expect(await repo.getSpaceScope(orgId, namespaceId)).toBe("company");
    expect(await repo.listSpaceUserRoles(orgId, namespaceId)).toEqual([
      { userId: ownerId, roleName: "manager" },
    ]);
  });
});
