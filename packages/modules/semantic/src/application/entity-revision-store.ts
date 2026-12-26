import type { Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { RevisionChangeKind, RevisionRecord, RevisionTargetType } from "../domain/revisions.js";

export interface AppendRevisionInput {
  orgId: Id;
  namespaceId: Id;
  targetType: RevisionTargetType;
  targetId: Id;
  effectiveFrom: string;
  effectiveTo?: string | null;
  value: unknown;
  changeKind: RevisionChangeKind;
  actorId: Id;
  eovId: Id;
  idempotencyKey?: string;
}

/**
 * Append-only revision writes plus the two cognition reads (design §6.3).
 * `appendRevision` must run inside the caller's business transaction: it
 * supersedes the previous revision at the same timestamp and never overlaps
 * recorded intervals for one target. A same-instant supersede leaves the prior
 * revision with an empty recorded interval `[T0, T0)` — consistent with
 * half-open semantics; Task 1.4's PG adapter must preserve that (the EXCLUDE
 * constraint accepts empty ranges). `idempotencyKey` is scoped to
 * `(orgId, namespaceId, targetType, targetId)`: a retried append to the same
 * target returns the original revision without a new version.
 *
 * `asOf` deliberately lacks a `kind` parameter (verbatim Task 0.5 brief); the
 * stage-0 fake merges fact/event revisions by `targetId` and is NOT
 * authoritative. Task 1.4 must settle the cross-kind behavior (or revise the
 * signature through the design doc) before the PG adapter ships.
 *
 * Stage 0 ships the contract only; the Postgres adapter over
 * fact_revisions/event_revisions lands in Task 1.4. `asOf` without
 * `recordedAsOf` answers with the current system cognition
 * (superseded_at IS NULL); `current` is the effective-time view of that belief.
 */
export interface EntityRevisionStorePort {
  appendRevision(trx: Transaction<Database>, input: AppendRevisionInput): Promise<RevisionRecord>;
  current(input: {
    orgId: Id;
    entityId: Id;
    kind: RevisionTargetType;
    at: string;
  }): Promise<RevisionRecord[]>;
  asOf(input: {
    orgId: Id;
    entityId: Id;
    asOf?: string;
    recordedAsOf?: string;
  }): Promise<RevisionRecord[]>;
}
