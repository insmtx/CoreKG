import {
  createAuthorizer,
  createGraphReadContextAuthority,
  createPermissionService,
  createPostgresReadFilter,
  type AuthorizedGraphReadContext,
  type Authorizer,
  type GraphReadContextAuthority,
} from "@corekg/permission";
import type { AuthenticatedCaller, Id, ResourceType } from "@corekg/shared";
import type { Db } from "@corekg/framework";
import { sql } from "kysely";
import { randomUUID } from "node:crypto";

export const aclCaller: AuthenticatedCaller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0 };

/** Allow-all filter + authorizer for fake-repository unit tests. */
export function fakeAuthority(): GraphReadContextAuthority {
  return createGraphReadContextAuthority({
    readFilter: {
      readableSql: () => sql<boolean>`true`,
      readableAnchorSql: () => sql<boolean>`true`,
    },
    authorize: { require: async () => undefined },
  });
}

/** Issues an allow-all context from the SAME authority the service was built with. */
export async function fakeCtx(
  authority: GraphReadContextAuthority,
  namespaceId: Id,
  orgId: Id = aclCaller.orgId,
): Promise<AuthorizedGraphReadContext> {
  return authority.issue({
    caller: { ...aclCaller, orgId },
    namespaceId,
    resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
  });
}

/** Real authority over the real SQL filter; the authorizer is injectable for unit tests. */
export function testAuthority(
  authorize: Authorizer = { require: async () => undefined },
): GraphReadContextAuthority {
  return createGraphReadContextAuthority({ readFilter: createPostgresReadFilter(), authorize });
}

/** Real authority backed by the permission tables of the test database. */
export function dbAuthority(db: Db): GraphReadContextAuthority {
  return createGraphReadContextAuthority({
    readFilter: createPostgresReadFilter(),
    authorize: createAuthorizer(createPermissionService(db)),
  });
}

/** Grants the fixture user space read and issues a matching real context. */
export async function spaceReader(
  db: Db,
  f: { orgId: Id; namespaceId: Id; userId: Id },
): Promise<{ authority: GraphReadContextAuthority; ctx: AuthorizedGraphReadContext }> {
  await bindReadRole(db, {
    orgId: f.orgId,
    namespaceId: f.namespaceId,
    userId: f.userId,
    resourceTypes: ["space"],
  });
  const authority = dbAuthority(db);
  const ctx = await authority.issue({
    caller: { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0 },
    namespaceId: f.namespaceId,
    resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
  });
  return { authority, ctx };
}

const shortId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Binds a fresh role with the given read permissions to one user in one namespace. */
export async function bindReadRole(
  db: Db,
  input: {
    orgId: Id;
    namespaceId: Id;
    userId: Id;
    resourceTypes: ResourceType[];
    roleName?: string;
  },
): Promise<void> {
  const role = await sql<{ id: string }>`
    insert into roles (public_id, org_id, name)
    values (${shortId()}, ${input.orgId}, ${input.roleName ?? `role ${shortId()}`})
    returning id
  `.execute(db);
  const roleId = Number(role.rows[0]!.id);
  for (const resourceType of input.resourceTypes) {
    await sql`
      insert into role_permissions (role_id, action, resource_type)
      values (${roleId}, 'read', ${resourceType})
    `.execute(db);
  }
  await sql`
    insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
    values (${shortId()}, ${input.orgId}, ${input.namespaceId}, 'user', ${input.userId}, ${roleId})
  `.execute(db);
}

/** One explicit user-level resource ACL row (allow or deny). */
export async function grantAcl(
  db: Db,
  input: {
    orgId: Id;
    namespaceId: Id;
    resourceType: ResourceType;
    resourceId: Id;
    userId: Id;
    effect: "allow" | "deny";
  },
): Promise<void> {
  await sql`
    insert into resource_acl
      (public_id, org_id, namespace_id, resource_type, resource_id, subject_type, subject_id, action, effect)
    values
      (${shortId()}, ${input.orgId}, ${input.namespaceId}, ${input.resourceType}, ${input.resourceId},
       'user', ${input.userId}, 'read', ${input.effect})
  `.execute(db);
}

export async function createUser(db: Db, orgId: Id): Promise<Id> {
  const user = await sql<{ id: string }>`
    insert into users (public_id, org_id, email)
    values (${shortId()}, ${orgId}, ${`${shortId()}@example.test`})
    returning id
  `.execute(db);
  return Number(user.rows[0]!.id);
}
