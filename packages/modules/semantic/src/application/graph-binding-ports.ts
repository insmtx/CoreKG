import type { Id } from "@corekg/shared";
import type { OntologyBindingChangeKind } from "../domain/effective-ontology.js";
import type { OntologyLayer } from "../domain/ontology.js";
import type { ResolvedOntologyView } from "../domain/ontology-resolution.js";

/** One breaking change that blocks an upgrade until the knowledge is fixed. */
export interface UpgradeBlocker {
  kind:
    | "missing_required"
    | "removed_class"
    | "removed_relation"
    | "deprecated_class_in_use"
    | "rule_violation";
  /** Logical class/relation key, `classKey.propertyKey`, or the rule id string. */
  key: string;
  count: number;
  sample: string[];
  /** Present for `rule_violation` blockers (wire-shaped, snake_case). */
  rule_id?: Id;
  rule_kind?: string;
  object_type?: "entity" | "relation" | "fact";
}

/** Counts + public_id samples of the knowledge an upgrade could impact. */
export interface UpgradeAffected {
  entityCount: number;
  relationCount: number;
  factCount: number;
  eventCount: number;
  samples: { entities: string[]; relations: string[]; facts: string[]; events: string[] };
}

/** A locked member version of the candidate EOV (public provenance only). */
export interface UpgradeCandidateMember {
  layer: OntologyLayer;
  version: number;
  ontologyPublicId: string;
}

/** Upgrade preview: candidate definition + impact report + blockers (§6.1). */
export interface UpgradeImpact {
  upgradeAvailable: boolean;
  currentHash: string | null;
  candidateHash: string;
  members: UpgradeCandidateMember[];
  affected: UpgradeAffected;
  blockers: UpgradeBlocker[];
  blocked: boolean;
}

export interface BindingChangeResult {
  eovId: Id;
  eovPublicId: string;
  bindingEventId: Id;
}

/** Public provenance label of one source version referenced by a view. */
export interface EovSourceLabel {
  ontologyPublicId: string;
  /** Null for graph-local versions, which have no family of their own. */
  familyPublicId: string | null;
}

/** One locked member of the bound EOV, addressed by public ids only. */
export interface EovViewMember {
  layer: OntologyLayer;
  version: number;
  ontologyPublicId: string;
  familyPublicId: string | null;
}

/** One append-only binding event; retained across rollback, newest first. */
export interface EovBindingHistoryEntry {
  changeKind: OntologyBindingChangeKind;
  fromEovPublicId: string | null;
  toEovPublicId: string;
  /** From the event impact JSON when it carries a string reason. */
  reason: string | null;
  createdAt: Date;
}

/** Read model for GET ontology-view: bound EOV + provenance + full history. */
export interface EovGraphView {
  eovPublicId: string;
  contentHash: string;
  createdAt: Date;
  resolvedView: ResolvedOntologyView;
  members: EovViewMember[];
  /** Every source version id in the snapshot -> its public label. */
  sourceLabels: Map<Id, EovSourceLabel>;
  history: EovBindingHistoryEntry[];
}

/**
 * The graph's effective-ontology binding (§6.1). Every accept/rollback and every
 * initial/local change appends a new immutable EOV and/or binding event in one
 * transaction; history is never rewritten. Rollback only re-points the binding
 * at an EOV the graph has bound before.
 */
export interface EffectiveOntologyBindingPort {
  /** Current bound EOV id; 404 when the graph has no binding yet. */
  current(graphId: Id): Promise<Id>;
  /** Bound EOV snapshot + provenance + binding history (read-only view). */
  view(graphId: Id): Promise<EovGraphView>;
  previewUpgrade(graphId: Id): Promise<UpgradeImpact>;
  acceptUpgrade(input: {
    graphId: Id;
    actorId: Id;
    /** Optimistic concurrency: 409 when the candidate moved since preview. */
    candidateHash?: string;
    reason?: string;
  }): Promise<BindingChangeResult>;
  rollback(input: {
    graphId: Id;
    targetEovPublicId: string;
    actorId: Id;
    reason?: string;
  }): Promise<BindingChangeResult>;
}

/** The graph fields the EOV writer needs; loaded once per use case. */
export interface BindingGraphContext {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  ontologyId: Id;
}

/** A built (not yet inserted) candidate EOV snapshot. */
export interface EovCandidate {
  /** Canonical merged view; `members` excludes the graph-local layer. */
  resolvedView: ResolvedOntologyView;
  contentHash: string;
  /** Published version ids to lock as member rows (local layer excluded). */
  memberVersionIds: Id[];
  members: UpgradeCandidateMember[];
}

/** A stored EOV snapshot addressed by its public id (rollback target). */
export interface StoredEov {
  id: Id;
  publicId: string;
  contentHash: string;
  resolvedView: ResolvedOntologyView;
}

/**
 * EOV construction + binding persistence. Write methods run inside the caller's
 * transaction (the repository is constructed on that transaction's handle); the
 * outbox event is appended on the same handle so nothing is half-committed.
 */
export interface EovBindingRepository {
  loadGraph(graphId: Id): Promise<BindingGraphContext | undefined>;
  /**
   * Row lock serializing every binding mutation (accept/rollback/local change)
   * for one graph, so concurrent use cases cannot fork its history.
   */
  lockGraph(graphId: Id): Promise<void>;
  /** Unbound graph ids above the cursor, ascending; one backfill page. */
  listUnboundGraphIds(afterId: Id, limit: number): Promise<Id[]>;
  currentBinding(graphId: Id): Promise<Id | undefined>;
  currentView(graph: BindingGraphContext): Promise<StoredEov | undefined>;
  /** Read model for the ontology-view route; undefined when unbound. */
  graphView(graph: BindingGraphContext): Promise<EovGraphView | undefined>;
  /** Walk the family chain, lock published members, merge local defs last. */
  prepareCandidate(graph: BindingGraphContext): Promise<EovCandidate>;
  insertEov(
    graph: BindingGraphContext,
    candidate: EovCandidate,
    actorId: Id | null,
  ): Promise<{ eovId: Id; eovPublicId: string }>;
  setBinding(graphId: Id, eovId: Id): Promise<void>;
  appendEvent(input: {
    graphId: Id;
    fromEovId: Id | null;
    toEovId: Id;
    changeKind: OntologyBindingChangeKind;
    actorId: Id | null;
    impact: Record<string, unknown> | null;
  }): Promise<Id>;
  /** Scoped to the graph: another graph's EOV is indistinguishable from missing. */
  findEovByPublicId(graphId: Id, publicId: string): Promise<StoredEov | undefined>;
  /** Whether this EOV appears in the graph's binding history (rollback guard). */
  everBound(graphId: Id, eovId: Id): Promise<boolean>;
  impact(
    graph: BindingGraphContext,
    current: ResolvedOntologyView | undefined,
    candidate: ResolvedOntologyView,
  ): Promise<{ affected: UpgradeAffected; blockers: UpgradeBlocker[] }>;
  /** Insert candidate + switch binding + append event + outbox, one transaction. */
  commitRebind(
    graph: BindingGraphContext,
    candidate: EovCandidate,
    changeKind: OntologyBindingChangeKind,
    actorId: Id | null,
    impact: Record<string, unknown> | null,
  ): Promise<BindingChangeResult>;
  /** Rollback re-points at an existing EOV; no new EOV row, same event/outbox. */
  commitRollback(
    graph: BindingGraphContext,
    target: StoredEov,
    actorId: Id | null,
    impact: Record<string, unknown> | null,
  ): Promise<BindingChangeResult>;
  /** initial / local_change: prepare + commit in the current transaction. */
  rebind(
    graph: BindingGraphContext,
    changeKind: "initial" | "local_change",
    actorId: Id | null,
  ): Promise<BindingChangeResult>;
}
