import type { EventEnvelope, GraphObjectSnapshot } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import type { RevisionWriter } from "./entity-revision-store.js";
import type { GraphObjectSnapshotReader } from "./graph-object-snapshot.js";
import type { EventRepository, FactRepository } from "./ports.js";

export type PublishRecordAction = "publish" | "update" | "deprecate" | "delete" | "restore";
export type PublishRecordActorType = "user" | "api_key" | "system";

/** One processing record in `publish_records` (design §6.6, Task 2.5). */
export interface PublishRecordInput {
  orgId: Id;
  namespaceId: Id;
  targetType: "entity" | "relation" | "fact" | "event";
  targetId: Id;
  targetPublicId: string;
  version: number;
  action: PublishRecordAction;
  /** Null for system/alias writes without a human actor. */
  publishedBy: Id | null;
  reason: string;
  snapshotBefore?: GraphObjectSnapshot | null;
  snapshotAfter?: GraphObjectSnapshot | null;
  /** Resolved from the target row's bound EOV when omitted. */
  effectiveOntologyVersionId?: Id | null;
  actorType?: PublishRecordActorType | undefined;
  auto?: boolean | undefined;
  policyHash?: string | null | undefined;
  restoredFrom?: Id | null | undefined;
}

/**
 * Transaction scope for fact/event revision writes: the row update, the
 * appended revision, the processing record and the outbox event commit (or
 * roll back) together. Repositories never open transactions.
 */
export interface KnowledgeWriteScope {
  facts: FactRepository;
  events: EventRepository;
  revisions: RevisionWriter;
  publish(event: EventEnvelope): Promise<boolean>;
  publishRecord(input: PublishRecordInput): Promise<void>;
  snapshots: GraphObjectSnapshotReader;
  deleteEvidenceLinks(targetType: "entity" | "relation" | "fact" | "event", targetId: Id): Promise<void>;
  /**
   * One DB timestamp per business change, shared by supersede + append + row
   * update. Taken after row locks so it never precedes a concurrent commit.
   */
  now(): Promise<Date>;
}

export interface KnowledgeTransactions {
  run<T>(fn: (scope: KnowledgeWriteScope) => Promise<T>): Promise<T>;
}
