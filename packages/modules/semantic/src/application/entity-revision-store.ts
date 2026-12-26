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
 * recorded intervals for one target. Stage 0 ships the contract only; the
 * Postgres adapter over fact_revisions/event_revisions lands in Task 1.4.
 * `asOf` without `recordedAsOf` answers with the current system cognition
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
