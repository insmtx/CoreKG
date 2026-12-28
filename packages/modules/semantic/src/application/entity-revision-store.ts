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
  /** Bound EOV at write time; null for legacy backfill. */
  eovId: Id | null;
  reason?: string;
  /**
   * Cognition timestamp shared with the caller's supersede/row update so one
   * business change lands on a single instant. Defaults to the transaction's
   * own clock when absent.
   */
  recordedAt?: string;
  idempotencyKey?: string;
}

/**
 * Append-only revision writes plus the two cognition reads (design §6.3).
 * `appendRevision` must run inside the caller's business transaction: it
 * supersedes the previous revision at the same timestamp and never overlaps
 * recorded intervals for one target. A same-instant supersede leaves the prior
 * revision with an empty recorded interval `[T0, T0)` — consistent with
 * half-open semantics; the PG adapter's EXCLUDE constraint accepts empty
 * ranges. `idempotencyKey` is scoped to `(orgId, namespaceId, targetType,
 * targetId)`: a retried append to the same target returns the original
 * revision without a new version.
 *
 * `kind` selects the revision table (fact_revisions / event_revisions); fact
 * and event ids share one sequence space, so a kind-less lookup could merge
 * unrelated histories (Task 1.4 port settlement).
 *
 * `asOf` without `recordedAsOf` answers with the current system cognition
 * (superseded_at IS NULL); `current` is the effective-time view of that belief.
 */
export interface EntityRevisionStorePort {
  appendRevision(trx: Transaction<Database>, input: AppendRevisionInput): Promise<RevisionRecord>;
  current(input: {
    orgId: Id;
    targetId: Id;
    kind: RevisionTargetType;
    at: string;
  }): Promise<RevisionRecord[]>;
  asOf(input: {
    orgId: Id;
    targetId: Id;
    kind: RevisionTargetType;
    asOf?: string;
    recordedAsOf?: string;
  }): Promise<RevisionRecord[]>;
}

/** Transaction-bound revision writer exposed by `KnowledgeWriteScope`. */
export interface RevisionWriter {
  append(input: AppendRevisionInput): Promise<RevisionRecord>;
}
