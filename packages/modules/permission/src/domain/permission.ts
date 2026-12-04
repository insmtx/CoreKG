import type { AclAction, Id, ResourceType } from "@corekg/shared";

/** Caller as seen by the permission module. `spaceIds` are the spaces the caller may reach. */
export interface Subject {
  type: "user" | "service_account" | "api_key";
  id: Id;
  orgId: Id;
  spaceIds: Id[];
}

export interface ResourceRef {
  type: ResourceType;
  id: Id;
  spaceId: Id;
}

export interface Decision {
  allowed: boolean;
  reason: string;
  matchedRule?: { type: "acl" | "role" | "policy" | "default"; id?: Id };
  aclTruncated?: boolean;
}

export interface VisibleSet {
  spaceIds: Id[];
  resourceIds: Id[];
  truncated: boolean;
}

export interface RoleBinding {
  spaceId: Id;
  roleId: Id;
}

export interface AclRow {
  id: Id;
  effect: "allow" | "deny";
}

export interface RolePermission {
  action: string;
  resourceType: string;
}

export interface CheckInput {
  subject: Subject;
  resource: ResourceRef;
  action: AclAction;
}
