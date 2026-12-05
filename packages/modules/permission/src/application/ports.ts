import type { AclAction, AuthenticatedCaller, Id, ResourceType } from "@corekg/shared";
import type { RawBuilder } from "kysely";
import type { AclRow, RoleBinding } from "../domain/permission.js";

/** Only these literal aliases may appear in a pushed-down read condition. */
export type ReadAlias = "e" | "r" | "f";

export interface ReadFilter {
  /** SQL boolean over the given alias. Must include space/org/ACL, never post-filter. */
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
  spaceId: Id;
  resourceType: ResourceType;
  resourceId: Id;
  action: AclAction;
}

export interface VisibleResourceQuery {
  orgId: Id;
  subjectType: "user" | "service_account" | "api_key";
  subjectId: Id;
  spaceIds: Id[];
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
  /** Role id granting `action` on `resourceType` in the space (or org level), if any. */
  findAllowingRole(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
    spaceId: Id,
    action: AclAction,
    resourceType: ResourceType,
  ): Promise<Id | undefined>;
  hasApiKeyScope(keyId: Id, spaceId: Id, action: AclAction): Promise<boolean>;
  listVisibleSpaces(
    orgId: Id,
    subjectType: string,
    subjectId: Id,
    action: AclAction,
  ): Promise<Id[]>;
  listAclResourceIds(query: VisibleResourceQuery): Promise<{ allow: Id[]; deny: Id[] }>;
}
