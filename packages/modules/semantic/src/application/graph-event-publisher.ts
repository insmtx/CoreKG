import type { EventEnvelope } from "@corekg/contracts";
import { PostgresOutboxWriter, type Database, type OutboxWriter } from "@corekg/framework";
import { sql, type Transaction } from "kysely";

/**
 * Transactional graph event publication (design §6.6/§6.7): the event lands in
 * the outbox inside the caller's business transaction, so a rollback removes
 * both. Re-publishing the same event id (the caller's idempotency key) is a
 * no-op, within one transaction or across retries; the unique index on
 * outbox_events.event_id is the backstop for concurrent publishers.
 */
export class GraphEventPublisher {
  constructor(private readonly writer: OutboxWriter = new PostgresOutboxWriter()) {}

  /** Returns true when the event was appended, false when it was already there. */
  async publish(trx: Transaction<Database>, event: EventEnvelope): Promise<boolean> {
    const existing = await sql`
      select 1 from outbox_events where event_id = ${event.event_id} limit 1
    `.execute(trx);
    if (existing.rows.length > 0) return false;
    try {
      await this.writer.append(trx, event);
      return true;
    } catch (error) {
      if (isDuplicateEventId(error)) return false;
      throw error;
    }
  }
}

function isDuplicateEventId(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    error.constraint === "uk_outbox_events_event_id"
  );
}
