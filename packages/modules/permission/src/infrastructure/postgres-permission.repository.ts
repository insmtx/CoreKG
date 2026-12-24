import { createId, type Db, type Database } from "@corekg/framework";
import type { Transaction } from "kysely";
import { sql } from "kysely";
import type { AclAction, Id, ResourceType } from "@corekg/shared";
import type {
  AclQuery,
  PermissionRepository,
  ResourceAclGrant,
  ResourceAclState,
  ResourceAclTarget,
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
      ["read", "space"],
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
      ["read", "space"],
      ["read", "document"],
      ["read", "passage"],
      ["read", "evidence"],
      ["read", "fact"],
      ["read", "entity"],
    ],
  },
];

function targetNamespaceId(target: ResourceAclTarget): Id {
  return target.namespaceId ?? 0;
}

export class PostgresPermissionRepository implements PermissionRepository {
  constructor(private readonly db: Db | Transaction<Database>) {}

  async runInTransaction<T>(
    fn: (
      repo: PermissionRepository,
      trx: Transaction<Database>,
    ) => Promise<T>,
  ): Promise<T> {
    if (this.db.isTransaction) {
      return fn(this, this.db as unknown as Transaction<Database>);
    }
    return (this.db as Db).transaction().execute((trx) =>
      fn(new PostgresPermissionRepository(trx), trx),
    );
  }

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
          (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
        values (${createId()}, ${orgId}, 0, 'user', ${Number(admin.user_id)}, ${ownerId})
        on conflict (subject_type, subject_id, role_id, namespace_id) do nothing
      `.execute(this.db);
    }
  }

  async listRoleBindings(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
  ): Promise<RoleBinding[]> {
    const result = await sql<{ namespace_id: string; role_id: string }>`
      select namespace_id, role_id from role_bindings
      where org_id = ${orgId} and subject_type = ${subjectType} and subject_id = ${subjectId}
    `.execute(this.db);
    return result.rows.map((row) => {
      const namespaceId = Number(row.namespace_id);
      return {
        namespaceId,
        roleId: Number(row.role_id),
      };
    });
  }

  async listSubjectDepartments(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
  ): Promise<Id[]> {
    const userId =
      subjectType === "user"
        ? subjectId
        : subjectType === "api_key"
          ? await this.apiKeyCreator(orgId, subjectId)
          : undefined;
    if (userId === undefined) {
      return [];
    }
    const result = await sql<{ id: string }>`
      with recursive dept_tree as (
        select d.id, d.parent_id
        from employees e
        join employee_departments ed on ed.employee_id = e.id
        join departments d on d.id = ed.department_id
        where e.org_id = ${orgId}
          and e.user_id = ${userId}
          and e.status = 'active'
          and d.status = 'active'
        union
        select parent.id, parent.parent_id
        from departments parent
        join dept_tree child on parent.id = child.parent_id
        where parent.status = 'active'
      )
      select distinct id from dept_tree order by id
    `.execute(this.db);
    return result.rows.map((row) => Number(row.id));
  }

  private async apiKeyCreator(orgId: Id, keyId: Id): Promise<Id | undefined> {
    const result = await sql<{ created_by: string | null }>`
      select created_by from api_keys where id = ${keyId} and org_id = ${orgId}
    `.execute(this.db);
    const createdBy = result.rows[0]?.created_by;
    return createdBy === null || createdBy === undefined ? undefined : Number(createdBy);
  }

  /** Subject itself plus inherited department chain and company/org subject. */
  private async expandedSubjects(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
  ): Promise<Array<{ type: string; id: Id }>> {
    const departments = await this.listSubjectDepartments(orgId, subjectType, subjectId);
    const subjects: Array<{ type: string; id: Id }> = [{ type: subjectType, id: subjectId }];
    for (const departmentId of departments) {
      subjects.push({ type: "department", id: departmentId });
    }
    subjects.push({ type: "company", id: orgId });
    return subjects;
  }

  async findAcl(query: AclQuery): Promise<AclRow[]> {
    const subjects = await this.expandedSubjects(
      query.orgId,
      query.subjectType,
      query.subjectId,
    );
    const pairs = sql.join(
      subjects.map((subject) => sql`(${subject.type}, ${subject.id}::bigint)`),
      sql`, `,
    );
    const result = await sql<{ id: string; effect: string }>`
      select id, effect from resource_acl
      where org_id = ${query.orgId}
        and namespace_id = ${query.namespaceId}
        and resource_type = ${query.resourceType}
        and resource_id = ${query.resourceId}
        and (subject_type, subject_id) in (${pairs})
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
    namespaceId: Id,
    action: AclAction,
    resourceType: ResourceType,
  ): Promise<Id | undefined> {
    const subjects = await this.expandedSubjects(orgId, subjectType, subjectId);
    const pairs = sql.join(
      subjects.map((subject) => sql`(${subject.type}, ${subject.id}::bigint)`),
      sql`, `,
    );
    const result = await sql<{ role_id: string }>`
      select rp.role_id
      from role_bindings rb
      join role_permissions rp on rp.role_id = rb.role_id
      where rb.org_id = ${orgId}
        and (rb.subject_type, rb.subject_id) in (${pairs})
        and rb.namespace_id in (0, ${namespaceId})
        and (rp.action = ${action} or rp.action = '*')
        and rp.resource_type in ('*', ${resourceType})
      limit 1
    `.execute(this.db);
    const roleId = result.rows[0]?.role_id;
    return roleId === undefined ? undefined : Number(roleId);
  }

  async hasApiKeyScope(keyId: Id, namespaceId: Id, action: AclAction): Promise<boolean> {
    const result = await sql<{ ok: number }>`
      select 1 as ok from api_key_scopes
      where key_id = ${keyId}
        and namespace_id = ${namespaceId}
        and action = ${action}
      limit 1
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async isCompanyScope(orgId: Id, namespaceId: Id): Promise<boolean> {
    const result = await sql<{ ok: number }>`
      select 1 as ok from namespaces
      where id = ${namespaceId} and org_id = ${orgId} and status = 'active'
        and public_scope = 'company'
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
    const subjects = await this.expandedSubjects(orgId, subjectType, subjectId);
    const pairs = sql.join(
      subjects.map((subject) => sql`(${subject.type}, ${subject.id}::bigint)`),
      sql`, `,
    );
    const result = await sql<{ namespace_id: string }>`
      select id as namespace_id from namespaces
      where org_id = ${orgId} and status = 'active'
        and exists (
          select 1 from role_bindings rb
          where rb.org_id = ${orgId}
            and (rb.subject_type, rb.subject_id) in (${pairs})
            and rb.namespace_id = 0
        )
      union
      select rb.namespace_id from role_bindings rb
      where rb.org_id = ${orgId}
        and (rb.subject_type, rb.subject_id) in (${pairs})
        and rb.namespace_id > 0
      union
      select g.dst_namespace_id as namespace_id from namespace_grants g
      join role_bindings rb
        on rb.namespace_id = g.src_namespace_id
      where rb.org_id = ${orgId}
        and (rb.subject_type, rb.subject_id) in (${pairs})
        and g.action = ${action}
      union
      select id as namespace_id from namespaces
      where org_id = ${orgId} and status = 'active'
        and public_scope = 'company' and ${action} = 'read'
    `.execute(this.db);
    return result.rows.map((row) => Number(row.namespace_id));
  }

  async listAclResourceIds(
    query: VisibleResourceQuery,
  ): Promise<{ allow: Id[]; deny: Id[] }> {
    if (query.namespaceIds.length === 0) {
      return { allow: [], deny: [] };
    }
    const subjects = await this.expandedSubjects(
      query.orgId,
      query.subjectType,
      query.subjectId,
    );
    const pairs = sql.join(
      subjects.map((subject) => sql`(${subject.type}, ${subject.id}::bigint)`),
      sql`, `,
    );
    const result = await sql<{ resource_id: string; effect: string }>`
      select resource_id, effect from resource_acl
      where org_id = ${query.orgId}
        and (subject_type, subject_id) in (${pairs})
        and resource_type = ${query.resourceType}
        and action = ${query.action}
        and namespace_id = any(${query.namespaceIds}::bigint[])
        and (expires_at is null or expires_at > now())
    `.execute(this.db);
    const allow: Id[] = [];
    const deny: Id[] = [];
    for (const row of result.rows) {
      (row.effect === "deny" ? deny : allow).push(Number(row.resource_id));
    }
    return { allow, deny };
  }

  async listSpaceUserRoles(
    orgId: Id,
    namespaceId: Id,
  ): Promise<Array<{ userId: Id; roleName: string }>> {
    const result = await sql<{ subject_id: string; name: string }>`
      select rb.subject_id, r.name
      from role_bindings rb
      join roles r on r.id = rb.role_id
      where rb.org_id = ${orgId}
        and rb.namespace_id = ${namespaceId}
        and rb.subject_type = 'user' and r.name in ('manager', 'viewer')
      order by r.name, rb.subject_id
    `.execute(this.db);
    return result.rows.map((row) => ({
      userId: Number(row.subject_id),
      roleName: row.name,
    }));
  }

  async listResourceAcl(query: ResourceAclTarget): Promise<ResourceAclState> {
    const namespaceId = targetNamespaceId(query);
    const result = await sql<{ subject_id: string; effect: string }>`
      select subject_id, effect from resource_acl
      where org_id = ${query.orgId}
        and namespace_id = ${namespaceId}
        and resource_type = ${query.resourceType}
        and resource_id = ${query.resourceId}
        and subject_type = 'user'
        and action = 'read'
        and (expires_at is null or expires_at > now())
    `.execute(this.db);
    const state: ResourceAclState = { bans: [], allows: [] };
    for (const row of result.rows) {
      const id = Number(row.subject_id);
      if (row.effect === "deny") {
        state.bans.push(id);
      } else {
        state.allows.push(id);
      }
    }
    return state;
  }

  async replaceResourceBans(
    input: ResourceAclTarget & { actorId: Id; bans: Id[] },
  ): Promise<void> {
    const namespaceId = targetNamespaceId(input);
    const apply = async (trx: Db): Promise<void> => {
      if (input.bans.length > 0) {
        await sql`
          delete from resource_acl
          where org_id = ${input.orgId}
            and namespace_id = ${namespaceId}
            and resource_type = ${input.resourceType}
            and resource_id = ${input.resourceId}
            and subject_type = 'user'
            and action = 'read'
            and effect = 'allow'
            and subject_id in (${sql.join(input.bans.map((id) => sql`${id}`), sql`, `)})
        `.execute(trx);
      }
      await sql`
        delete from resource_acl
        where org_id = ${input.orgId}
          and namespace_id = ${namespaceId}
          and resource_type = ${input.resourceType}
          and resource_id = ${input.resourceId}
          and subject_type = 'user'
          and action = 'read'
          and effect = 'deny'
      `.execute(trx);
      for (const userId of input.bans) {
        await sql`
          insert into resource_acl
            (public_id, org_id, namespace_id, resource_type, resource_id,
             subject_type, subject_id, action, effect, created_by)
          values
            (${createId()}, ${input.orgId}, ${namespaceId}, ${input.resourceType}, ${input.resourceId},
             'user', ${userId}, 'read', 'deny', ${input.actorId})
          on conflict (resource_type, resource_id, subject_type, subject_id, action)
          do update set
            effect = 'deny',
            created_by = excluded.created_by,
            expires_at = null,
            namespace_id = excluded.namespace_id
        `.execute(trx);
      }
    };
    if (this.db.isTransaction) {
      await apply(this.db);
      return;
    }
    await this.db.transaction().execute(apply);
  }

  async upsertResourceAcl(input: ResourceAclGrant): Promise<void> {
    const namespaceId = targetNamespaceId(input);
    await sql`
      insert into resource_acl
        (public_id, org_id, namespace_id, resource_type, resource_id,
         subject_type, subject_id, action, effect, created_by)
      values
        (${createId()}, ${input.orgId}, ${namespaceId}, ${input.resourceType}, ${input.resourceId},
         ${input.subjectType}, ${input.subjectId}, ${input.action}, ${input.effect}, ${input.actorId})
      on conflict (resource_type, resource_id, subject_type, subject_id, action)
      do update set
        effect = excluded.effect,
        namespace_id = excluded.namespace_id,
        created_by = excluded.created_by,
        expires_at = null
    `.execute(this.db);
  }

  async getSpaceScope(orgId: Id, namespaceId: Id): Promise<"company" | "custom"> {
    const result = await sql<{ public_scope: string }>`
      select public_scope from namespaces
      where org_id = ${orgId} and id = ${namespaceId}
    `.execute(this.db);
    return result.rows[0]?.public_scope === "company" ? "company" : "custom";
  }

  async setSpaceAccess(
    orgId: Id,
    namespaceId: Id,
    access: {
      scope: "company" | "custom";
      managerUserIds: Id[];
      viewerUserIds: Id[];
    },
  ): Promise<void> {
    const apply = async (trx: Db): Promise<void> => {
      const roles = await sql<{ id: string; name: string }>`
        select id, name from roles
        where org_id = ${orgId} and name in ('manager', 'viewer')
      `.execute(trx);
      const roleIds = new Map(roles.rows.map((row) => [row.name, Number(row.id)]));
      if (roleIds.size > 0) {
        await sql`
          delete from role_bindings
          where org_id = ${orgId}
            and namespace_id = ${namespaceId}
            and subject_type = 'user'
            and role_id in (${sql.join(
              [...roleIds.values()].map((id) => sql`${id}`),
              sql`, `,
            )})
        `.execute(trx);
      }
      const bindings: Array<{ userId: Id; roleName: string }> = [
        ...access.managerUserIds.map((userId) => ({ userId, roleName: "manager" })),
        ...access.viewerUserIds.map((userId) => ({ userId, roleName: "viewer" })),
      ];
      const seen = new Set<string>();
      for (const binding of bindings) {
        const key = `${binding.userId}:${binding.roleName}`;
        const roleId = roleIds.get(binding.roleName);
        if (roleId === undefined || seen.has(key)) {
          continue;
        }
        seen.add(key);
        await sql`
          insert into role_bindings
            (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
          values
            (${createId()}, ${orgId}, ${namespaceId}, 'user', ${binding.userId}, ${roleId})
          on conflict (subject_type, subject_id, role_id, namespace_id) do nothing
        `.execute(trx);
      }
      await sql`
        update namespaces set public_scope = ${access.scope}, updated_at = now()
        where org_id = ${orgId} and id = ${namespaceId}
      `.execute(trx);
    };
    // A graph space is created inside the semantic transaction; reuse it instead of nesting.
    if (this.db.isTransaction) {
      await apply(this.db);
      return;
    }
    await this.db.transaction().execute(apply);
  }
}
