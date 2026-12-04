import { createId, type Db } from "@corekg/framework";
import { sql } from "kysely";
import type { AclAction, Id, ResourceType } from "@corekg/shared";
import type {
  AclQuery,
  PermissionRepository,
  VisibleResourceQuery,
} from "../application/ports.js";
import type { AclRow, RoleBinding } from "../domain/permission.js";

interface SystemRole {
  readonly name: string;
  readonly description: string;
  readonly permissions: ReadonlyArray<readonly [action: string, resourceType: string]>;
}

const SYSTEM_ROLES: readonly SystemRole[] = [
  { name: "owner", description: "Full control", permissions: [["*", "*"]] },
  {
    name: "manager",
    description: "Manage content",
    permissions: [
      ["read", "*"],
      ["write", "*"],
      ["delete", "*"],
      ["publish", "*"],
    ],
  },
  {
    name: "editor",
    description: "Edit content",
    permissions: [
      ["read", "document"],
      ["write", "document"],
      ["read", "passage"],
      ["write", "passage"],
      ["read", "evidence"],
      ["write", "evidence"],
    ],
  },
  {
    name: "viewer",
    description: "Read content",
    permissions: [
      ["read", "document"],
      ["read", "passage"],
      ["read", "evidence"],
      ["read", "fact"],
      ["read", "entity"],
    ],
  },
];

export class PostgresPermissionRepository implements PermissionRepository {
  constructor(private readonly db: Db) {}

  async listOrgIds(): Promise<Id[]> {
    const result = await sql<{ id: string }>`
      select id from organizations where status = 'active'
    `.execute(this.db);
    return result.rows.map((row) => Number(row.id));
  }

  async ensureSystemRoles(orgId: Id): Promise<void> {
    for (const role of SYSTEM_ROLES) {
      const inserted = await sql<{ id: string }>`
        insert into roles (public_id, org_id, name, description, is_system)
        values (${createId()}, ${orgId}, ${role.name}, ${role.description}, true)
        on conflict (org_id, name) do update set is_system = true
        returning id
      `.execute(this.db);
      const roleId = Number(inserted.rows[0]?.id);
      if (!Number.isFinite(roleId)) {
        continue;
      }
      for (const [action, resourceType] of role.permissions) {
        await sql`
          insert into role_permissions (role_id, action, resource_type)
          values (${roleId}, ${action}, ${resourceType})
          on conflict (role_id, action, resource_type) do nothing
        `.execute(this.db);
      }
    }
  }

  async bindSysAdmins(orgId: Id): Promise<void> {
    const owner = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'owner'
    `.execute(this.db);
    const ownerId = Number(owner.rows[0]?.id);
    if (!Number.isFinite(ownerId)) {
      return;
    }
    const admins = await sql<{ user_id: string }>`
      select user_id from employees
      where org_id = ${orgId} and sys_role = 'sys_admin' and status = 'active'
    `.execute(this.db);
    for (const admin of admins.rows) {
      await sql`
        insert into role_bindings
          (public_id, org_id, space_id, subject_type, subject_id, role_id)
        values (${createId()}, ${orgId}, 0, 'user', ${Number(admin.user_id)}, ${ownerId})
        on conflict (subject_type, subject_id, role_id, space_id) do nothing
      `.execute(this.db);
    }
  }

  async listRoleBindings(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
  ): Promise<RoleBinding[]> {
    const result = await sql<{ space_id: string; role_id: string }>`
      select space_id, role_id from role_bindings
      where org_id = ${orgId} and subject_type = ${subjectType} and subject_id = ${subjectId}
    `.execute(this.db);
    return result.rows.map((row) => ({
      spaceId: Number(row.space_id),
      roleId: Number(row.role_id),
    }));
  }

  async findAcl(query: AclQuery): Promise<AclRow[]> {
    const result = await sql<{ id: string; effect: string }>`
      select id, effect from resource_acl
      where org_id = ${query.orgId}
        and space_id = ${query.spaceId}
        and resource_type = ${query.resourceType}
        and resource_id = ${query.resourceId}
        and subject_type = ${query.subjectType}
        and subject_id = ${query.subjectId}
        and action = ${query.action}
        and (expires_at is null or expires_at > now())
      order by effect desc
    `.execute(this.db);
    return result.rows.map((row) => ({
      id: Number(row.id),
      effect: row.effect === "deny" ? "deny" : "allow",
    }));
  }

  async findAllowingRole(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
    spaceId: Id,
    action: AclAction,
    resourceType: ResourceType,
  ): Promise<Id | undefined> {
    const result = await sql<{ role_id: string }>`
      select rp.role_id
      from role_bindings rb
      join role_permissions rp on rp.role_id = rb.role_id
      where rb.org_id = ${orgId}
        and rb.subject_type = ${subjectType}
        and rb.subject_id = ${subjectId}
        and rb.space_id in (0, ${spaceId})
        and (rp.action = ${action} or rp.action = '*')
        and rp.resource_type in ('*', ${resourceType})
      limit 1
    `.execute(this.db);
    const roleId = result.rows[0]?.role_id;
    return roleId === undefined ? undefined : Number(roleId);
  }

  async hasApiKeyScope(keyId: Id, spaceId: Id, action: AclAction): Promise<boolean> {
    const result = await sql<{ ok: number }>`
      select 1 as ok from api_key_scopes
      where key_id = ${keyId} and space_id = ${spaceId} and action = ${action}
      limit 1
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async listVisibleSpaces(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
    action: AclAction,
  ): Promise<Id[]> {
    const result = await sql<{ space_id: string }>`
      select id as space_id from knowledge_spaces
      where org_id = ${orgId} and status = 'active'
        and exists (
          select 1 from role_bindings rb
          where rb.org_id = ${orgId}
            and rb.subject_type = ${subjectType}
            and rb.subject_id = ${subjectId}
            and rb.space_id = 0
        )
      union
      select rb.space_id from role_bindings rb
      where rb.org_id = ${orgId}
        and rb.subject_type = ${subjectType}
        and rb.subject_id = ${subjectId}
        and rb.space_id > 0
      union
      select g.dst_space_id from space_grants g
      join role_bindings rb on rb.space_id = g.src_space_id
      where rb.org_id = ${orgId}
        and rb.subject_type = ${subjectType}
        and rb.subject_id = ${subjectId}
        and g.action = ${action}
    `.execute(this.db);
    return result.rows.map((row) => Number(row.space_id));
  }

  async listAclResourceIds(
    query: VisibleResourceQuery,
  ): Promise<{ allow: Id[]; deny: Id[] }> {
    if (query.spaceIds.length === 0) {
      return { allow: [], deny: [] };
    }
    const result = await sql<{ resource_id: string; effect: string }>`
      select resource_id, effect from resource_acl
      where org_id = ${query.orgId}
        and subject_type = ${query.subjectType}
        and subject_id = ${query.subjectId}
        and resource_type = ${query.resourceType}
        and action = ${query.action}
        and space_id = any(${query.spaceIds})
        and (expires_at is null or expires_at > now())
    `.execute(this.db);
    const allow: Id[] = [];
    const deny: Id[] = [];
    for (const row of result.rows) {
      (row.effect === "deny" ? deny : allow).push(Number(row.resource_id));
    }
    return { allow, deny };
  }
}
