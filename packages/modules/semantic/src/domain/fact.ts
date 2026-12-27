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
  namespaceId: Id;
  subjectId: Id;
  /** Public id of the subject entity, resolved by the repository. */
  subjectPublicId: string;
  predicate: string;
  /** Bound EOV / declaring property at write time; null on legacy rows. */
  effectiveOntologyVersionId: Id | null;
  propertyKey: string | null;
  propertyId: Id | null;
  value: FactValue;
  validFrom: Date;
  validTo: Date | null;
  recordedAt: Date;
  visibility: Visibility;
  status: KnowledgeStatus;
  /** Optimistic-lock version; bumped on every revision append. */
  version: number;
  confidence: number | null;
}

/** Canonical text form stored in `facts.object_value`. */
export function formatFactValue(value: FactValue): string {
  switch (value.type) {
    case "string":
      return value.value;
    case "number":
      return String(value.value);
    case "time":
      return value.value.toISOString();
    case "bool":
      return value.value ? "true" : "false";
  }
}
