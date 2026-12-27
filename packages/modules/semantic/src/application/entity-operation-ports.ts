import type { EventEnvelope } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import type {
  ChangeAction,
  EntityOperation,
  EntityOperationChange,
  EntityOperationStatus,
  EntityOperationTargetType,
  EntityOperationType,
  OperationObjectState,
  RevertConflict,
  RevertResult,
  RevertStatus,
} from "../domain/entity-operations.js";
import type { EntityRepository } from "./ports.js";
import type { ResolutionRepository } from "./resolution-ports.js";

export type { RevertConflict, RevertResult };

export interface MergeInput {
  orgId: Id;
  namespaceId: Id;
  canonicalPublicId: string;
  mergedPublicId: string;
  actorId: Id;
  reason: string;
  /** Unique per namespace; a replay returns the recorded operation/result. */
  idempotencyKey: string;
  actorType?: string;
  /** Decided resolution candidate, marked accepted in the same transaction. */
  resolutionCandidatePublicId?: string;
}

export interface SplitSelection {
  name: string;
  /** Restores this merged entity instead of creating a sibling when it merges into the source. */
  mergedEntityPublicId?: string;
  relations?: string[];
  facts?: string[];
  events?: string[];
  aliases?: string[];
}

export interface SplitInput {
  orgId: Id;
  namespaceId: Id;
  sourcePublicId: string;
  splits: SplitSelection[];
  actorId: Id;
  reason: string;
  idempotencyKey: string;
  actorType?: string;
}

export interface RevertInput {
  operationPublicId: string;
  idempotencyKey: string;
  actorId: Id;
  reason: string;
}

export interface AffectedChange {
  targetType: EntityOperationTargetType;
  targetPublicId: string;
  action: ChangeAction;
}

export interface EntityOperationResult {
  operationPublicId: string;
  canonicalPublicId?: string;
  affected: AffectedChange[];
}

/** Narrow port consumed by ResolutionService so the legacy routes delegate. */
export interface EntityOperationPort {
  merge(input: MergeInput): Promise<EntityOperationResult>;
  split(input: SplitInput): Promise<EntityOperationResult>;
  revert(input: RevertInput): Promise<RevertResult>;
  /**
   * Recorded result of an already-committed key in this namespace, or null.
   * Lets callers replay BEFORE guarding on current object/candidate state.
   * Org scoping comes from the caller's org-scoped candidate/entity lookup.
   */
  replay(namespaceId: Id, idempotencyKey: string): Promise<EntityOperationResult | null>;
}

export interface NewOperation {
  orgId: Id;
  namespaceId: Id;
  operationType: EntityOperationType;
  status?: EntityOperationStatus;
  idempotencyKey: string;
  actorId: Id | null;
  actorType: string;
  reason: string;
  beforeSnapshot: OperationObjectState | null;
  afterSnapshot: OperationObjectState | null;
  reversesOperationId?: Id | null;
  retryOfOperationId?: Id | null;
  revertStatus?: RevertStatus;
  revertSummary?: Record<string, unknown> | null;
}

export interface NewOperationChange {
  targetType: EntityOperationTargetType;
  targetId: Id;
  targetPublicId: string;
  changeAction: ChangeAction;
  beforeState: OperationObjectState | null;
  afterState: OperationObjectState | null;
  beforeVersion: number | null;
  afterVersion: number | null;
  revertStatus?: RevertStatus;
  revertResult?: Record<string, unknown> | null;
}

/** Constrained lifecycle projection; business content is never updated. */
export interface OperationProjection {
  status?: EntityOperationStatus;
  revertedByOperationId?: Id | null;
  revertStatus?: RevertStatus;
  revertSummary?: Record<string, unknown> | null;
}

export interface ChangeProjection {
  revertStatus: RevertStatus;
  revertResult: Record<string, unknown> | null;
}

export interface TargetState {
  id: Id;
  state: OperationObjectState;
}

/** History projection: operation plus public-safe actor and linked operations. */
export interface OperationHistoryEntry {
  operation: EntityOperation;
  actorPublicId: string | null;
  reversesOperationPublicId: string | null;
  revertedByOperationPublicId: string | null;
}

/**
 * Transaction-bound operation log + object snapshot store. Repositories never
 * open transactions themselves; savepoints isolate per-object conditional
 * restores so one conflict cannot abort the whole revert.
 */
export interface EntityOperationRepository {
  /** Org/namespace of an operation or legacy audit, for route authorization. */
  findOperationScope(publicId: string): Promise<{ orgId: Id; namespaceId: Id } | undefined>;
  findOperationByPublicId(publicId: string): Promise<EntityOperation | undefined>;
  findOperationByPublicIdForOrg(orgId: Id, publicId: string): Promise<EntityOperation | undefined>;
  findOperationByIdempotencyKey(namespaceId: Id, key: string): Promise<EntityOperation | undefined>;
  /** History query; every filter is pushed into SQL. */
  listOperations(input: {
    orgId: Id;
    namespaceId: Id;
    entityPublicId?: string;
    operationPublicId?: string;
    limit: number;
  }): Promise<OperationHistoryEntry[]>;
  insertOperation(input: NewOperation): Promise<EntityOperation>;
  insertChanges(operationId: Id, changes: NewOperationChange[]): Promise<void>;
  listChanges(operationId: Id): Promise<EntityOperationChange[]>;
  latestReverseOperation(originalId: Id): Promise<EntityOperation | undefined>;
  /** Monotonic status guard (completed -> partially_reverted -> reverted) lives in SQL. */
  projectOperation(operationId: Id, projection: OperationProjection): Promise<void>;
  /** Object-level projection; `restored` is terminal and never rewritten. */
  projectChange(changeId: Id, projection: ChangeProjection): Promise<void>;
  /** Legacy merge/split audits without a change set are not revertable. */
  legacyAuditExists(publicId: string): Promise<boolean>;
  /** Latest merge change row for one entity, used to restore its pre-merge status. */
  findMergeChangeForEntity(entityId: Id): Promise<EntityOperationChange | undefined>;

  lockTarget(targetType: EntityOperationTargetType, targetId: Id): Promise<boolean>;
  loadState(targetType: EntityOperationTargetType, targetId: Id): Promise<OperationObjectState | undefined>;
  /** Full business-field write; versioned objects guard on expectedVersion and bump. */
  applyState(
    targetType: EntityOperationTargetType,
    targetId: Id,
    state: OperationObjectState,
    expectedVersion: number | null,
  ): Promise<boolean>;
  /** Re-creates a dropped object with its original internal id (alias/evidence_link). */
  insertObject(targetType: EntityOperationTargetType, targetId: Id, state: OperationObjectState): Promise<void>;
  deleteObject(targetType: EntityOperationTargetType, targetId: Id): Promise<void>;
  /** Creates the merged-name alias on the canonical entity (source='merge'). */
  createAlias(input: {
    orgId: Id;
    namespaceId: Id;
    entityId: Id;
    alias: string;
    normalizedAlias: string;
    source: string;
  }): Promise<TargetState>;

  listRelationStatesByEntity(entityId: Id): Promise<TargetState[]>;
  listFactStatesByEntity(entityId: Id): Promise<TargetState[]>;
  listEventStatesByEntity(entityId: Id): Promise<TargetState[]>;
  listAliasStatesByEntity(entityId: Id): Promise<TargetState[]>;
  listEvidenceLinkStates(
    targetType: "entity" | "relation" | "fact" | "event",
    targetId: Id,
  ): Promise<TargetState[]>;
  findAliasStateByNormalized(namespaceId: Id, normalizedAlias: string): Promise<TargetState | undefined>;

  savepoint(name: string): Promise<void>;
  rollbackToSavepoint(name: string): Promise<void>;
  releaseSavepoint(name: string): Promise<void>;
  /** Appends an integration event on the same transaction handle. */
  appendEvent(event: EventEnvelope): Promise<void>;
  /** Removes the legacy merge audit so a reverted entity can be merged again. */
  deleteLegacyMergeAudit(mergedEntityId: Id): Promise<void>;
  /**
   * Candidate publication mappings follow merge/split identity (Task 2.4
   * ruling 8); append-only, written inside the operation transaction.
   */
  appendMergeCandidateMappings(mergedId: Id, canonicalId: Id, canonicalPublicId: string): Promise<void>;
  appendSplitCandidateMappings(sourceId: Id, targets: Array<{ id: Id; publicId: string }>): Promise<void>;
}

export interface EntityOperationScope {
  operations: EntityOperationRepository;
  entities: EntityRepository;
  resolutions: ResolutionRepository;
}

export interface EntityOperationRunOptions {
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
}

export interface EntityOperationTransactions {
  run<T>(fn: (scope: EntityOperationScope) => Promise<T>, options?: EntityOperationRunOptions): Promise<T>;
}
