import type { AclAction, AuthenticatedCaller, Id, ResourceType } from "@corekg/shared";
import type { RawBuilder } from "kysely";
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

export interface PermissionRepository {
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
  /** True when the namespace is readable by every member of its org. */
  isCompanyScope(orgId: Id, namespaceId: Id): Promise<boolean>;
  listVisibleSpaces(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
    action: AclAction,
  ): Promise<Id[]>;
  listAclResourceIds(query: VisibleResourceQuery): Promise<{ allow: Id[]; deny: Id[] }>;
  listSpaceUserRoles(
    orgId: Id,
    namespaceId: Id,
  ): Promise<Array<{ userId: Id; roleName: string }>>;
  /** Atomically replaces the namespace's scope and manager/viewer bindings. */
  setSpaceAccess(
    orgId: Id,
    namespaceId: Id,
    access: {
      scope: "company" | "custom";
      managerUserIds: Id[];
      viewerUserIds: Id[];
    },
  ): Promise<void>;
  getSpaceScope(orgId: Id, namespaceId: Id): Promise<"company" | "custom">;
  /** Explicit user-level read acl rows for one resource. */
  listResourceAcl(query: ResourceAclTarget): Promise<ResourceAclState>;
  /** Replaces the resource's deny list; bans win over prior allows. */
  replaceResourceBans(
    input: ResourceAclTarget & { actorId: Id; bans: Id[] },
  ): Promise<void>;
}

export interface ResourceAclTarget {
  orgId: Id;
  namespaceId?: Id;
  /** @deprecated use namespaceId */
  spaceId?: Id;
  resourceType: ResourceType;
  resourceId: Id;
}

export interface ResourceAclState {
  bans: Id[];
  allows: Id[];
}
