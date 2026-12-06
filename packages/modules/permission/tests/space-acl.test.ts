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
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'default') returning id
    `.execute(db());
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${createId()}, ${orgId}, ${Number(workspace.rows[0]?.id)}, 'alpha') returning id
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
      spaceId: Number(space.rows[0]?.id),
      ownerId: Number(owner.rows[0]?.id),
      memberId: Number(member.rows[0]?.id),
      service,
    };
  }

  it("binds the creator as manager so the new space stays visible", async () => {
    const { orgId, spaceId, ownerId, service } = await fixture();
    await service.bindCreator({ orgId, spaceId, userId: ownerId });

    expect(await service.visibleSpaceIds({ orgId, actor: { kind: "user", userId: ownerId } })).toContain(spaceId);
    expect(await service.writableSpaceIds({ orgId, actor: { kind: "user", userId: ownerId } })).toContain(spaceId);
  });

  it("round-trips manager and viewer roles and scope", async () => {
    const { orgId, spaceId, ownerId, memberId, service } = await fixture();
    await service.bindCreator({ orgId, spaceId, userId: ownerId });

    await service.write({
      orgId,
      spaceId,
      actor: { kind: "user", userId: ownerId },
      scope: "custom",
      managerUserIds: [ownerId],
      viewerUserIds: [memberId],
    });

    expect(await service.read({ orgId, spaceId })).toEqual({
      scope: "custom",
      managerUserIds: [ownerId],
      viewerUserIds: [memberId],
    });
    expect(await service.visibleSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).toContain(spaceId);
    expect(await service.writableSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).not.toContain(spaceId);
  });

  it("refuses acl writes from a viewer and from an unbound member", async () => {
    const { orgId, spaceId, ownerId, memberId, service } = await fixture();
    await service.bindCreator({ orgId, spaceId, userId: ownerId });
    await service.write({
      orgId,
      spaceId,
      actor: { kind: "user", userId: ownerId },
      scope: "custom",
      managerUserIds: [ownerId],
      viewerUserIds: [memberId],
    });

    for (const userId of [memberId, ownerId + 9999]) {
      await expect(
        service.write({
          orgId,
          spaceId,
          actor: { kind: "user", userId },
          scope: "company",
          managerUserIds: [userId],
          viewerUserIds: [],
        }),
      ).rejects.toMatchObject({ status: 403 });
    }
  });

  it("makes a company-scope space readable by any org member but not writable", async () => {
    const { orgId, spaceId, ownerId, memberId, service } = await fixture();
    await service.bindCreator({ orgId, spaceId, userId: ownerId });
    await service.write({
      orgId,
      spaceId,
      actor: { kind: "user", userId: ownerId },
      scope: "company",
      managerUserIds: [ownerId],
      viewerUserIds: [],
    });

    expect(await service.visibleSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).toContain(spaceId);
    expect(await service.writableSpaceIds({ orgId, actor: { kind: "user", userId: memberId } })).not.toContain(spaceId);
  });
});

describeDb("space acl inside a caller transaction", () => {
  const db = useTestDb();

  it("reuses the outer transaction instead of nesting one", async () => {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'default') returning id
    `.execute(db());
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${createId()}, ${orgId}, ${Number(workspace.rows[0]?.id)}, 'alpha') returning id
    `.execute(db());
    const owner = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, ${'owner-' + createId() + '@example.com'}) returning id
    `.execute(db());
    const spaceId = Number(space.rows[0]?.id);
    const ownerId = Number(owner.rows[0]?.id);
    await new PermissionService(new PostgresPermissionRepository(db())).seed();

    await db().transaction().execute(async (trx) => {
      await new PostgresPermissionRepository(trx).setSpaceAccess(orgId, spaceId, {
        scope: "company",
        managerUserIds: [ownerId],
        viewerUserIds: [],
      });
    });

    const repo = new PostgresPermissionRepository(db());
    expect(await repo.getSpaceScope(orgId, spaceId)).toBe("company");
    expect(await repo.listSpaceUserRoles(orgId, spaceId)).toEqual([
      { userId: ownerId, roleName: "manager" },
    ]);
  });
});
