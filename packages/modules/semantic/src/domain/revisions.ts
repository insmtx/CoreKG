import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { intervalsOverlap, isValidAt } from "./validity.js";

export type RevisionTargetType = "fact" | "event";

export type RevisionChangeKind = "publish" | "update" | "deprecate" | "restore" | "conflict_mark";

/**
 * One append-only revision of a fact/event (design §6.3). Two half-open time
 * axes: effective [effectiveFrom, effectiveTo) is real-world validity;
 * recorded [recordedAt, supersededAt) is system cognition, null supersededAt
 * meaning "current belief". Stage 0: contract + pure logic only; the PG tables
 * land in Task 1.4.
 */
export interface RevisionRecord {
  id: Id;
  orgId: Id;
  namespaceId: Id;
  targetType: RevisionTargetType;
  targetId: Id;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  value: unknown;
  changeKind: RevisionChangeKind;
  /** Null on legacy backfill rows whose creator is unknown. */
  actorId: Id | null;
  /** Bound EOV at write time; null on legacy backfill rows. */
  eovId: Id | null;
  reason: string;
  recordedAt: string;
  supersededAt: string | null;
  idempotencyKey?: string;
}

function instant(value: string): number {
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    throw new AppError("invalid_time", 422, `invalid timestamp: ${value}`);
  }
  return time;
}

/** Rejects empty/inverted effective intervals; a null end means "still true". */
export function validateEffectiveInterval(effectiveFrom: string, effectiveTo: string | null): void {
  const from = instant(effectiveFrom);
  if (effectiveTo !== null && from >= instant(effectiveTo)) {
    throw new AppError(
      "invalid_interval",
      422,
      "effective interval must be half-open [from, to) with from < to",
    );
  }
}

/** Recorded-time hit: recorded_at <= t AND (superseded_at IS NULL OR t < superseded_at). */
export function isRecordedHit(recordedAt: string, supersededAt: string | null, at: string): boolean {
  const time = instant(at);
  return instant(recordedAt) <= time && (supersededAt === null || time < instant(supersededAt));
}

/** True when two recorded intervals share an instant; touching at an endpoint does not overlap. */
export function recordedIntervalsOverlap(
  aFrom: string,
  aTo: string | null,
  bFrom: string,
  bTo: string | null,
): boolean {
  return intervalsOverlap(
    new Date(aFrom),
    aTo === null ? null : new Date(aTo),
    new Date(bFrom),
    bTo === null ? null : new Date(bTo),
  );
}

/**
 * Dual-parameter intersection: with both times given, returns revisions the
 * system believed at `recordedAsOf` that were effective at `asOf`. Either
 * filter alone applies just its own axis; neither returns everything.
 */
export function selectRevisions(
  records: RevisionRecord[],
  query: { asOf?: string; recordedAsOf?: string },
): RevisionRecord[] {
  // Validate both axes up front: an invalid timestamp is a caller error, not
  // an empty result, and must fail even when there are no records to filter.
  if (query.asOf !== undefined) instant(query.asOf);
  if (query.recordedAsOf !== undefined) instant(query.recordedAsOf);
  return records.filter((record) => {
    if (
      query.recordedAsOf !== undefined &&
      !isRecordedHit(record.recordedAt, record.supersededAt, query.recordedAsOf)
    ) {
      return false;
    }
    if (
      query.asOf !== undefined &&
      !isValidAt(
        new Date(record.effectiveFrom),
        record.effectiveTo === null ? null : new Date(record.effectiveTo),
        new Date(query.asOf),
      )
    ) {
      return false;
    }
    return true;
  });
}
