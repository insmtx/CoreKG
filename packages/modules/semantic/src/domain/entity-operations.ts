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

/** What one operation did to one object. */
export type ChangeAction =
  | "merge"
  | "create"
  | "restore"
  | "retarget"
  | "deprecate"
  | "conflict"
  | "migrate"
  | "drop"
  | "skip";

/** Public-safe object reference; internal ids never cross the API boundary. */
export interface TargetRef {
  targetType: EntityOperationTargetType;
  targetPublicId: string;
}

export interface RevertConflict {
  target: TargetRef;
  diff: unknown;
}

/** Persisted camelCase projection of a reverse operation's outcome. */
export interface RevertResult {
  operationStatus: "reverted" | "partially_reverted";
  restored: TargetRef[];
  conflicts: RevertConflict[];
}

function parseTargetRef(value: unknown): TargetRef | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.targetType !== "string" ||
    !TARGET_TYPE_LOCK_ORDER.includes(record.targetType as EntityOperationTargetType) ||
    typeof record.targetPublicId !== "string"
  ) {
    return undefined;
  }
  return {
    targetType: record.targetType as EntityOperationTargetType,
    targetPublicId: record.targetPublicId,
  };
}

/**
 * Validates a persisted revert summary; undefined when malformed. The single
 * reader of the stored camelCase shape, shared by replay and the API boundary.
 */
export function parseRevertSummary(value: unknown): RevertResult | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const summary = value as Record<string, unknown>;
  const status = summary.operationStatus;
  if (status !== "reverted" && status !== "partially_reverted") return undefined;
  if (!Array.isArray(summary.restored) || !Array.isArray(summary.conflicts)) return undefined;
  const restored: TargetRef[] = [];
  for (const item of summary.restored) {
    const target = parseTargetRef(item);
    if (target === undefined) return undefined;
    restored.push(target);
  }
  const conflicts: RevertConflict[] = [];
  for (const item of summary.conflicts) {
    if (typeof item !== "object" || item === null) return undefined;
    const record = item as Record<string, unknown>;
    const target = parseTargetRef(record.target);
    if (target === undefined) return undefined;
    conflicts.push({ target, diff: record.diff });
  }
  return { operationStatus: status, restored, conflicts };
}

/** One before/after change row per affected object; snapshots are immutable. */
export interface EntityOperationChange {
  id: Id;
  operationId: Id;
  targetType: EntityOperationTargetType;
  targetId: Id;
  targetPublicId: string;
  changeAction: ChangeAction;
  beforeState: OperationObjectState | null;
  afterState: OperationObjectState | null;
  beforeVersion: number | null;
  afterVersion: number | null;
  revertStatus: RevertStatus;
  revertResult: Record<string, unknown> | null;
  createdAt: Date;
}

export const OPERATION_STATE_SCHEMA_VERSION = 1;

/** Fixed multi-object lock order (§6.2); same type locks by target_id ascending. */
export const TARGET_TYPE_LOCK_ORDER: readonly EntityOperationTargetType[] = [
  "entity",
  "relation",
  "fact",
  "event",
  "alias",
  "evidence_link",
];

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

/**
 * Snapshots round-trip through JSONB (key order is not stable), so equality
 * compares canonical serializations, never reference identity.
 */
export function statesEqual(
  a: OperationObjectState | null,
  b: OperationObjectState | null,
): boolean {
  if (a === null || b === null) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

/** Field-level difference persisted as the conflict diff; null states count as missing. */
export function stateDiff(
  expected: OperationObjectState | null,
  current: OperationObjectState | null,
): Record<string, { expected: unknown; actual: unknown }> {
  const diff: Record<string, { expected: unknown; actual: unknown }> = {};
  const keys = new Set([
    ...Object.keys(expected ?? {}),
    ...Object.keys(current ?? {}),
  ]);
  for (const key of keys) {
    const left = expected?.[key];
    const right = current?.[key];
    if (canonicalJson(left) !== canonicalJson(right)) {
      diff[key] = { expected: left ?? null, actual: right ?? null };
    }
  }
  return diff;
}
