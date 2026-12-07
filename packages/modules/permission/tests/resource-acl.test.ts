import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId } from "@corekg/framework";
import { PermissionService } from "../src/application/permission-service.js";
import { createResourceAclService } from "../src/module.js";
import { PostgresPermissionRepository } from "../src/infrastructure/postgres-permission.repository.js";
import { describeDb, useTestDb } from "./support/db.js";

describeDb("resource acl", () => {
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
    const userIds: number[] = [];
    for (const name of ["one", "two", "three"]) {
      const user = await sql<{ id: string }>`
        insert into users (public_id, email)
        values (${createId()}, ${`${name}-${createId()}@example.com`}) returning id
      `.execute(db());
      userIds.push(Number(user.rows[0]?.id));
    }
    const repo = new PostgresPermissionRepository(db());
    const permission = new PermissionService(repo);
    await permission.seed();
    return {
      orgId,
      spaceId: Number(space.rows[0]?.id),
      userIds,
      permission,
      service: createResourceAclService(db()),
    };
  }

  async function allow(input: {
    orgId: number;
    spaceId: number;
    resourceId: number;
    userId: number;
  }): Promise<void> {
    await sql`
      insert into resource_acl
        (public_id, org_id, space_id, resource_type, resource_id, subject_type, subject_id, action, effect)
      values
        (${createId()}, ${input.orgId}, ${input.spaceId}, 'document', ${input.resourceId}, 'user', ${input.userId}, 'read', 'allow')
    `.execute(db());
  }

  it("reads and replaces bans for a document", async () => {
    const { orgId, spaceId, userIds, service } = await fixture();
    const target = { orgId, spaceId, resourceType: "document" as const, resourceId: 42 };

    const state = await service.replaceBans({
      ...target,
      actorId: userIds[0]!,
      bans: [userIds[1]!],
    });

    expect(state.scope).toBe("custom");
    expect(state.bans).toEqual([userIds[1]]);
    expect(state.allows).toEqual([]);
    expect(await service.read(target)).toEqual(state);
  });

  it("drops an explicit allow when the same user is banned", async () => {
    const { orgId, spaceId, userIds, service } = await fixture();
    const target = { orgId, spaceId, resourceType: "document" as const, resourceId: 7 };
    await allow({ ...target, userId: userIds[1]! });
    await allow({ ...target, userId: userIds[2]! });

    const state = await service.replaceBans({
      ...target,
      actorId: userIds[0]!,
      bans: [userIds[1]!],
    });

    expect(state.bans).toEqual([userIds[1]]);
    expect(state.allows).toEqual([userIds[2]]);
  });

  it("makes the permission core see an explicit deny", async () => {
    const { orgId, spaceId, userIds, permission, service } = await fixture();
    const resourceId = 9;
    await service.replaceBans({
      orgId,
      spaceId,
      resourceType: "document",
      resourceId,
      actorId: userIds[0]!,
      bans: [userIds[1]!],
    });

    const decision = await permission.check({
      subject: { type: "user", id: userIds[1]!, orgId, spaceIds: [spaceId] },
      resource: { type: "document", id: resourceId, spaceId },
      action: "read",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("explicit_deny");
  });

  it("clears bans no longer listed", async () => {
    const { orgId, spaceId, userIds, service } = await fixture();
    const target = { orgId, spaceId, resourceType: "document" as const, resourceId: 11 };
    await service.replaceBans({
      ...target,
      actorId: userIds[0]!,
      bans: [userIds[1]!, userIds[2]!],
    });
    const state = await service.replaceBans({
      ...target,
      actorId: userIds[0]!,
      bans: [userIds[2]!],
    });
    expect(state.bans).toEqual([userIds[2]]);
  });
});
