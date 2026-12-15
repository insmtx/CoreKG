import type { Id } from "@corekg/shared";

export interface SpaceAccessActor {
  kind: "user" | "api_key";
  userId: Id;
  apiKeyId?: Id;
}

export interface SpaceAclSnapshot {
  scope: "company" | "custom";
  managerUserIds: Id[];
  viewerUserIds: Id[];
}

/**
 * Structural port over permission's space ACL service. Tenancy owns member
 * public ids; permission owns role bindings and the space scope column.
 */
export interface SpaceAccessPort {
  visibleSpaceIds(input: { orgId: Id; actor: SpaceAccessActor }): Promise<Id[]>;
  writableSpaceIds(input: { orgId: Id; actor: SpaceAccessActor }): Promise<Id[]>;
  bindCreator(input: { orgId: Id; namespaceId: Id; userId: Id }): Promise<void>;
  read(input: { orgId: Id; namespaceId: Id }): Promise<SpaceAclSnapshot>;
  write(input: {
    orgId: Id;
    namespaceId: Id;
    actor: SpaceAccessActor;
    scope: "company" | "custom";
    managerUserIds: Id[];
    viewerUserIds: Id[];
  }): Promise<SpaceAclSnapshot>;
}
