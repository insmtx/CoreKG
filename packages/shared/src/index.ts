/** Internal primary key. Never crosses the API boundary; use PublicId there. */
export type Id = number;

/**
 * Resolved read scope for one space. Produced by the permission module and
 * consumed by every knowledge adapter (PG, ES, graph) so filtering stays pushed
 * down instead of post-filtered.
 */
export interface Visibility {
  orgId: number;
  spaceId: number;
  visibility: "space" | "restricted";
  aclRead: number[];
  truncated: boolean;
}

export type AclAction = "read" | "write" | "delete" | "publish";

export type ResourceType =
  | "organization"
  | "workspace"
  | "space"
  | "source"
  | "document"
  | "passage"
  | "entity"
  | "relation"
  | "fact";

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
