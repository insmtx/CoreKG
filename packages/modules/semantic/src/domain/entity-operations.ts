import type { Id } from "@corekg/shared";

export type EntityOperationType = "merge" | "split" | "revert_merge" | "revert_split";

/**
 * No `failed`: a failed original rolls back entirely and leaves no row; a
 * revert restoring nothing returns an error without a row. Monotonic
 * projection: completed -> partially_reverted -> reverted.
 */
export type EntityOperationStatus = "completed" | "reverted" | "partially_reverted";

/** Object-level recovery projection, never replaced by the operation status. */
export type RevertStatus = "pending" | "restored" | "conflict";

export type EntityOperationTargetType =
  | "entity"
  | "relation"
  | "fact"
  | "event"
  | "alias"
  | "evidence_link";

/** Full business-field snapshot; immutable once written. */
export interface OperationObjectState {
  schemaVersion: number;
  [field: string]: unknown;
}

/**
 * Unified merge/split/revert log. Business content is insert-only; only the
 * lifecycle projection (status, revertedByOperationId, revertStatus,
 * revertSummary) is updated atomically by reverse operations.
 */
export interface EntityOperation {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  operationType: EntityOperationType;
  status: EntityOperationStatus;
  /** Unique per namespace. */
  idempotencyKey: string;
  actorId: Id | null;
  actorType: string;
  reason: string;
  beforeSnapshot: OperationObjectState | null;
  afterSnapshot: OperationObjectState | null;
  reversesOperationId: Id | null;
  retryOfOperationId: Id | null;
  revertedByOperationId: Id | null;
  revertStatus: RevertStatus;
  revertSummary: Record<string, unknown> | null;
  createdAt: Date;
}

/** One before/after change row per affected object; snapshots are immutable. */
export interface EntityOperationChange {
  id: Id;
  operationId: Id;
  targetType: EntityOperationTargetType;
  targetId: Id;
  targetPublicId: string;
  changeAction: string;
  beforeState: OperationObjectState | null;
  afterState: OperationObjectState | null;
  beforeVersion: number | null;
  afterVersion: number | null;
  revertStatus: RevertStatus;
  revertResult: Record<string, unknown> | null;
  createdAt: Date;
}
