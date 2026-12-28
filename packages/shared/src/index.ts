/** Internal primary key. Never crosses the API boundary; use PublicId there. */
export type Id = number;

/**
 * Resolved read scope for one namespace. Produced by the permission module and
 * consumed by every knowledge adapter (PG, ES, graph) so filtering stays pushed
 * down instead of post-filtered.
 */
export interface Visibility {
  orgId: number;
  namespaceId: number;
  visibility: "space" | "restricted";
  aclRead: number[];
  truncated: boolean;
}

export type AclAction = "read" | "write" | "delete" | "publish";

export type ResourceType =
  | "organization"
  | "space"
  | "source"
  | "document"
  | "passage"
  | "evidence"
  | "entity"
  | "relation"
  | "fact"
  | "file";

/**
 * Authenticated caller as seen by a service. Structurally compatible with the
 * tenancy module's `Principal`, so no adapter is needed at the assembly layer.
 */
export interface AuthenticatedCaller {
  orgId: number;
  userId: number;
  uinId: number;
  employeeId: number;
  sysRole?: string;
  apiKeyId?: number;
}

export type SubjectType = "user" | "group" | "service_account" | "api_key";
