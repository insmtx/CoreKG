import type { Id } from "@corekg/shared";
import type { KnowledgeStatus, Visibility } from "./status.js";

export type FactValue =
  | { type: "string"; value: string }
  | { type: "number"; value: number }
  | { type: "time"; value: Date }
  | { type: "bool"; value: boolean };

/** Entity-to-literal statement. Entity-to-entity links are relations. */
export interface Fact {
  id: Id;
  publicId: string;
  orgId: Id;
  spaceId: Id;
  subjectId: Id;
  predicate: string;
  value: FactValue;
  validFrom: Date;
  validTo: Date | null;
  recordedAt: Date;
  visibility: Visibility;
  status: KnowledgeStatus;
}
