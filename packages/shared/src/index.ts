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
  | "passage";

export type SubjectType = "user" | "group" | "service_account" | "api_key";
