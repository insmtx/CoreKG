import type { Id } from "@corekg/shared";
import type { KnowledgeStatus, Visibility } from "./status.js";

/** Something that happened at a point in time, anchored to a subject entity. */
export interface KnowledgeEvent {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  eventType: string;
  subjectId: Id;
  /** Public id of the subject entity, resolved by the repository. */
  subjectPublicId: string;
  /** Bound EOV at write time; null on legacy rows. */
  effectiveOntologyVersionId: Id | null;
  occurredAt: Date;
  recordedAt: Date;
  properties: Record<string, unknown>;
  confidence: number | null;
  visibility: Visibility;
  status: KnowledgeStatus;
  /** Optimistic-lock version; bumped on every revision append. */
  version: number;
}
