import type { EventEnvelope } from "@corekg/contracts";
import {
  PostgresOutboxWriter,
  type Database,
  type IdempotentOutboxWriter,
} from "@corekg/framework";
import type { Transaction } from "kysely";

/**
 * Transactional graph event publication (design §6.6/§6.7): the event lands in
 * the outbox inside the caller's business transaction, so a rollback removes
 * both. Re-publishing the same event id (the caller's idempotency key) is a
 * true no-op via the framework's ON CONFLICT append — even against a racing
 * uncommitted insert — and never aborts the caller's transaction.
 */
export class GraphEventPublisher {
  constructor(private readonly writer: IdempotentOutboxWriter = new PostgresOutboxWriter()) {}

  /** Returns true when the event was appended, false when it was already there. */
  async publish(trx: Transaction<Database>, event: EventEnvelope): Promise<boolean> {
    return this.writer.appendIdempotent(trx, event);
  }
}
