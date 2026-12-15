import type { Id } from "@corekg/shared";
import type { KnowledgeStatus, Visibility } from "./status.js";

/** Entity-to-entity edge. Literal values live in facts, not here. */
export interface Relation {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  relationTypeId: Id;
  /** Denormalized names/public ids for API responses. */
  relationTypeName: string;
  subjectPublicId: string;
  objectPublicId: string;
  objectId: Id;
  properties: Record<string, unknown>;
  validFrom: Date;
  validTo: Date | null;
  visibility: Visibility;
  version: number;
  status: KnowledgeStatus;
}
