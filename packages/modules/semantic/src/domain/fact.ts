import type { Id } from "@corekg/shared";
import type { KnowledgeStatus, Visibility } from "./status.js";
import { intervalsOverlap } from "./validity.js";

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
      // jsonb round-trips time values as ISO strings; accept both forms.
      return new Date(value.value).toISOString();
    case "bool":
      return value.value ? "true" : "false";
  }
}

/** Statuses a fact reaches once formally published; drafts are never conflicts. */
const CONFLICT_STATUSES = new Set<KnowledgeStatus>(["published", "deprecated", "conflicted"]);

/**
 * A resolvable conflict pair: same subject and predicate, overlapping
 * half-open validity, differing values, and both sides formally published
 * (deprecated/conflicted sides stay resolvable so replays keep working).
 */
export function isFactConflictPair(a: Fact, b: Fact): boolean {
  return (
    a.subjectId === b.subjectId &&
    a.predicate === b.predicate &&
    CONFLICT_STATUSES.has(a.status) &&
    CONFLICT_STATUSES.has(b.status) &&
    intervalsOverlap(a.validFrom, a.validTo, b.validFrom, b.validTo) &&
    (a.value.type !== b.value.type || formatFactValue(a.value) !== formatFactValue(b.value))
  );
}
