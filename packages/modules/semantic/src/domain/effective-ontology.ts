import type { Id } from "@corekg/shared";

/**
 * Immutable resolved ontology snapshot bound to one graph. Rows are
 * append-only (database-enforced); members lock published version references
 * at insert time and stay resolvable after the target version is archived.
 */
export interface EffectiveOntologyVersion {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  graphId: Id;
  contentHash: string;
  resolvedView: ResolvedOntologyView;
  createdBy: Id | null;
  createdAt: Date;
}

/**
 * Snapshot payload envelope. The full class/property/relation projection
 * schema is owned by the EOV resolver (stage 0 task 0.2).
 */
export interface ResolvedOntologyView {
  schemaVersion: number;
  [section: string]: unknown;
}

export interface EffectiveOntologyVersionMember {
  effectiveVersionId: Id;
  ontologyVersionId: Id;
}

export type OntologyBindingChangeKind = "initial" | "local_change" | "upgrade" | "rollback";

/** Append-only history of a graph's EOV binding changes. */
export interface GraphOntologyBindingEvent {
  id: Id;
  graphId: Id;
  fromEffectiveVersionId: Id | null;
  toEffectiveVersionId: Id;
  changeKind: OntologyBindingChangeKind;
  actorId: Id | null;
  impact: Record<string, unknown> | null;
  createdAt: Date;
}
