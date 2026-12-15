import type { Id } from "@corekg/shared";

export type ReviewDecision = "approved" | "rejected" | "conflicted";
export type PublishAction = "publish" | "deprecate";
export type PublishTarget = "entity" | "relation" | "fact" | "event";

export interface PublishRecord {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  targetType: PublishTarget;
  targetId: Id;
  targetPublicId: string;
  version: number;
  action: PublishAction;
  publishedBy: Id | null;
  evidenceIds: Id[];
  reason: string;
  createdAt: Date;
}
