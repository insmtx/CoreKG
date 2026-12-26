import type { AclAction, AuthenticatedCaller, Id, ResourceType } from "@corekg/shared";
import type { RawBuilder, Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { AclRow, RoleBinding } from "../domain/permission.js";

/** Only these literal aliases may appear in a pushed-down read condition. */
export type ReadAlias = "e" | "r" | "f";

export interface ReadFilter {
  /** SQL boolean over the given alias. Must include namespace/org/ACL, never post-filter. */
  readableSql(
    resourceType: ResourceType,
    caller: AuthenticatedCaller,
    alias: ReadAlias,
  ): RawBuilder<boolean>;
  /**
   * Same ACL decision for anchor resources that carry no `visibility` column
   * (document / passage / evidence). Readable only via explicit allow or role
   * grant after deny/scope, matching `PermissionService.check`'s default-deny.
   */
  readableAnchorSql(
    resourceType: ResourceType,
    caller: AuthenticatedCaller,
    alias: ReadAlias,
  ): RawBuilder<boolean>;
}

export interface AclQuery {
  orgId: Id;
  subjectType: "user" | "service_account" | "api_key";
  subjectId: Id;
  namespaceId: Id;
  resourceType: ResourceType;
  resourceId: Id;
  action: AclAction;
}

export interface VisibleResourceQuery {
  orgId: Id;
  subjectType: "user" | "service_account" | "api_key";
  subjectId: Id;
  namespaceIds: Id[];
  resourceType: ResourceType;
  action: AclAction;
}

export type PermissionTrx = Transaction<Database>;

export interface PermissionRepository {
  /** Runs a multi-statement ACL change and its audit row in one transaction. */
  runInTransaction<T>(
    fn: (repo: PermissionRepository, trx: PermissionTrx) => Promise<T>,
  ): Promise<T>;
  listOrgIds(): Promise<Id[]>;
  ensureSystemRoles(orgId: Id): Promise<void>;
  bindSysAdmins(orgId: Id): Promise<void>;
  listRoleBindings(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
  ): Promise<RoleBinding[]>;
  findAcl(query: AclQuery): Promise<AclRow[]>;
  /** Role id granting `action` on `resourceType` in the namespace (or org level), if any. */
  findAllowingRole(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
    namespaceId: Id,
    action: AclAction,
    resourceType: ResourceType,
  ): Promise<Id | undefined>;
  hasApiKeyScope(keyId: Id, namespaceId: Id, action: AclAction): Promise<boolean>;
  listVisibleSpaces(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
  ): Promise<Id[]>;
  /** Department chain (self + ancestors) owned by the subject's employee, for ACL inheritance. */
  listSubjectDepartments(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
  ): Promise<Id[]>;
  listAclResourceIds(query: VisibleResourceQuery): Promise<{ allow: Id[]; deny: Id[] }>;
  listSpaceUserRoles(
    orgId: Id,
    namespaceId: Id,
  ): Promise<Array<{ userId: Id; roleName: string }>>;
  /** Atomically replaces the namespace's manager/viewer bindings. */
  setSpaceAccess(
    orgId: Id,
    namespaceId: Id,
    access: {
      managerUserIds: Id[];
      viewerUserIds: Id[];
    },
  ): Promise<void>;
  /** Explicit user-level read acl rows for one resource. */
  listResourceAcl(query: ResourceAclTarget): Promise<ResourceAclState>;
  /** Replaces the resource's deny list; bans win over prior allows. */
  replaceResourceBans(
    input: ResourceAclTarget & { actorId: Id; bans: Id[] },
  ): Promise<void>;
  /** Upserts one explicit resource ACL row (user/department/company allow or deny). */
  upsertResourceAcl(input: ResourceAclGrant): Promise<void>;
}

export interface ResourceAclGrant extends ResourceAclTarget {
  subjectType: "user" | "group" | "service_account" | "api_key" | "department" | "company";
  subjectId: Id;
  action: AclAction;
  effect: "allow" | "deny";
  actorId: Id;
}

export interface ResourceAclTarget {
  orgId: Id;
  namespaceId?: Id;
  resourceType: ResourceType;
  resourceId: Id;
}

export interface ResourceAclState {
  bans: Id[];
  allows: Id[];
}
