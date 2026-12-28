import type { AuthenticatedCaller, Id, ResourceType } from "@corekg/shared";
import { sql, type RawBuilder } from "kysely";
import type { ReadAlias } from "../application/ports.js";

const ALIASES: Readonly<Record<ReadAlias, string>> = { e: "e", r: "r", f: "f" };

interface Subject {
  type: "user" | "api_key";
  id: Id;
}

/**
 * Pushes the 1.3 read decision into SQL for graph queries: org boundary, API
 * key scope, explicit deny, explicit allow and role allow, in that order.
 * Space membership is the caller's CTE job; this only sees resource-level ACL.
 */
export function createPostgresReadFilter(): {
  readableSql(
    resourceType: ResourceType,
    caller: AuthenticatedCaller,
    alias: ReadAlias,
  ): RawBuilder<boolean>;
  readableAnchorSql(
    resourceType: ResourceType,
    caller: AuthenticatedCaller,
    alias: ReadAlias,
  ): RawBuilder<boolean>;
} {
  const condition = (
    resourceType: ResourceType,
    caller: AuthenticatedCaller,
    alias: ReadAlias,
    withVisibility: boolean,
  ): RawBuilder<boolean> => {
    const ref = sql.ref(ALIASES[alias]);
    const namespaceId = sql`${ref}.namespace_id`;
    const subject = subjectOf(caller);
    const ownerUserId =
      caller.apiKeyId === undefined
        ? sql`${caller.userId}::bigint`
        : sql`(select created_by from api_keys where id = ${caller.apiKeyId} and org_id = ${caller.orgId})`;
    const departmentIds = sql`(
      with recursive dept_tree as (
        select d.id, d.parent_id
        from employees emp
        join employee_departments ed on ed.employee_id = emp.id
        join departments d on d.id = ed.department_id
        where emp.org_id = ${caller.orgId}
          and emp.user_id = ${ownerUserId}
          and emp.status = 'active'
          and d.status = 'active'
        union
        select parent.id, parent.parent_id
        from departments parent
        join dept_tree child on parent.id = child.parent_id
        where parent.status = 'active'
      )
      select id from dept_tree
    )`;
    const subjectMatches = (columnType: RawBuilder<unknown>, columnId: RawBuilder<unknown>) => sql`
      (
        (${columnType} = ${subject.type} and ${columnId} = ${subject.id})
        or (${columnType} = 'department' and ${columnId} in ${departmentIds})
        or (${columnType} = 'company' and ${columnId} = ${caller.orgId})
      )
    `;
    const acl = (effect: "allow" | "deny") => sql`
      exists (
        select 1 from resource_acl a
        where a.org_id = ${ref}.org_id
          and a.namespace_id = ${namespaceId}
          and a.resource_type = ${resourceType}
          and a.resource_id = ${ref}.id
          and a.action = 'read'
          and (a.expires_at is null or a.expires_at > now())
          and ${subjectMatches(sql`a.subject_type`, sql`a.subject_id`)}
          and a.effect = ${effect}
      )
    `;
    const roleAllow = sql`
      exists (
        select 1 from role_bindings rb
        join role_permissions rp on rp.role_id = rb.role_id
        where rb.org_id = ${ref}.org_id
          and rb.namespace_id in (0, ${namespaceId})
          and ${subjectMatches(sql`rb.subject_type`, sql`rb.subject_id`)}
          and (rp.action = 'read' or rp.action = '*')
          and rp.resource_type in ('*', ${resourceType})
      )
    `;
    // A key caller is authorised as the key itself, matching PermissionService.check.
    const scope =
      caller.apiKeyId === undefined
        ? sql`true`
        : sql`
          exists (
            select 1 from api_key_scopes s
            where s.key_id = ${caller.apiKeyId}
              and s.namespace_id = ${namespaceId}
              and s.action = 'read'
          )
        `;
    // Visibility-bearing rows default to space-readable; anchor rows (no
    // visibility column) are default-deny and need an explicit allow or role.
    const grant = withVisibility
      ? sql`(${ref}.visibility = 'space' or ${acl("allow")} or ${roleAllow})`
      : sql`(${acl("allow")} or ${roleAllow})`;
    return sql<boolean>`
      ${ref}.org_id = ${caller.orgId}
      and ${scope}
      and not ${acl("deny")}
      and ${grant}
    `;
  };
  return {
    readableSql(resourceType, caller, alias) {
      return condition(resourceType, caller, alias, true);
    },
    readableAnchorSql(resourceType, caller, alias) {
      return condition(resourceType, caller, alias, false);
    },
  };
}

function subjectOf(caller: AuthenticatedCaller): Subject {
  return caller.apiKeyId === undefined
    ? { type: "user", id: caller.userId }
    : { type: "api_key", id: caller.apiKeyId };
}
