import type { AclAction, Id, ResourceType } from "@corekg/shared";

/** Caller as seen by the permission module. `namespaceIds` are the namespaces the caller may reach. */
export interface Subject {
  type: "user" | "service_account" | "api_key";
  id: Id;
  orgId: Id;
  namespaceIds: Id[];
}

export interface ResourceRef {
  type: ResourceType;
  id: Id;
  namespaceId?: Id;
}

export interface Decision {
  allowed: boolean;
  reason: string;
  matchedRule?: { type: "acl" | "role" | "policy" | "default"; id?: Id };
  aclTruncated?: boolean;
}

export interface VisibleSet {
  namespaceIds: Id[];
  resourceIds: Id[];
  truncated: boolean;
}

export interface RoleBinding {
  namespaceId: Id;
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
