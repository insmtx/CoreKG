import { sql } from "kysely";
import { type Db, type IdempotentOutboxWriter } from "@corekg/framework";
import type {
  KnowledgeTransactions,
  KnowledgeWriteScope,
} from "../application/knowledge-transactions.js";
import { PostgresEntityRevisionStore } from "./postgres-entity-revision.store.js";
import { PostgresEventRepository } from "./postgres-event.repository.js";
import { PostgresFactRepository } from "./postgres-fact.repository.js";
import { appendPublishRecord, createGraphObjectSnapshotReader, deleteEvidenceLinks } from "./postgres-publish-record.js";

/**
 * One transaction per fact/event business change: row update, revision
 * append, processing record and outbox event commit together. `now()` is the
 * single DB timestamp shared by supersede, append and the row update. It uses
 * clock_timestamp() (not now()): callers take it after acquiring row locks, so
 * a write that waited on a concurrent commit still records a later instant.
 */
export class PostgresKnowledgeTransactions implements KnowledgeTransactions {
  constructor(
    private readonly db: Db,
    private readonly outbox: IdempotentOutboxWriter,
  ) {}

  run<T>(fn: (scope: KnowledgeWriteScope) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      const store = new PostgresEntityRevisionStore(trx);
      return fn({
        facts: new PostgresFactRepository(trx),
        events: new PostgresEventRepository(trx),
        revisions: { append: (input) => store.appendRevision(trx, input) },
        publish: (event) => this.outbox.appendIdempotent(trx, event),
        publishRecord: async (input) => {
          await appendPublishRecord(trx, input);
        },
        snapshots: createGraphObjectSnapshotReader(trx),
        deleteEvidenceLinks: (targetType, targetId) => deleteEvidenceLinks(trx, targetType, targetId),
        now: async () =>
          (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(trx)).rows[0]!.now,
      });
    });
  }
}
