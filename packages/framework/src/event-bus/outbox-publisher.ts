import { parseEvent, type EventEnvelope } from "@corekg/contracts";
import { sql, type Transaction } from "kysely";
import type { Database, Db } from "../db/client.js";
import { createId } from "../id/public-id.js";
import type { ConsumerRegistry } from "./consumer-registry.js";

export interface OutboxWriter {
  /** Must run in the same transaction as the business write. */
  append(trx: Transaction<Database>, event: EventEnvelope): Promise<void>;
}

/** Validates the event against its schema, then appends it to the outbox. */
export class PostgresOutboxWriter implements OutboxWriter {
  async append(trx: Transaction<Database>, event: EventEnvelope): Promise<void> {
    const parsed = parseEvent(event);
    const namespaceId = parsed.namespace_id ?? parsed.space_id ?? "";
    const spaceId = parsed.space_id ?? parsed.namespace_id ?? "";
    await sql`
      insert into outbox_events (
        event_id, event_type, event_version, aggregate_type, aggregate_id,
        aggregate_version, org_id, space_id, namespace_id, payload, occurred_at, trace_id
      ) values (
        ${parsed.event_id}, ${parsed.event_type}, ${parsed.event_version},
        ${parsed.aggregate_type}, ${parsed.aggregate_id}, ${parsed.aggregate_version},
        ${parsed.org_id}, ${spaceId}, ${namespaceId}, ${JSON.stringify(parsed.payload)}::jsonb,
        ${parsed.occurred_at}::timestamptz, ${parsed.trace_id}
      )
    `.execute(trx);
  }
}

export interface OutboxPublisherOptions {
  db: Db;
  registry: ConsumerRegistry;
  pollIntervalMs?: number;
  batchSize?: number;
  maxAttempts?: number;
  /** Claim lease; a crashed publisher's rows are retaken after this. */
  lockMs?: number;
  workerId?: string;
  onError?: (error: Error) => void;
}

interface OutboxRow {
  id: string;
  event_id: string;
  event_type: string;
  event_version: number;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: string;
  org_id: string;
  space_id: string | null;
  namespace_id: string | null;
  payload: unknown;
  occurred_at: Date;
  trace_id: string;
}

/**
 * Polls pending outbox rows and hands them to in-process consumers.
 * A row is claimed by one publisher at a time; each consumer marks an event
 * in `event_consumer_inbox` after its handler succeeds, so a retried row only
 * re-runs the consumers that have not finished.
 */
export class OutboxPublisher {
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly lockMs: number;
  private readonly workerId: string;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(private readonly options: OutboxPublisherOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 200;
    this.batchSize = options.batchSize ?? 100;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.lockMs = options.lockMs ?? 30_000;
    this.workerId = options.workerId ?? `publisher-${createId()}`;
  }

  /** Processes one batch; returns how many rows were marked published. */
  async drain(): Promise<number> {
    const rows = await sql<OutboxRow>`
      update outbox_events set
        locked_by = ${this.workerId},
        locked_until = now() + (${this.lockMs} * interval '1 millisecond')
      where id in (
        select id from outbox_events
        where status = 'pending'
          and (locked_until is null or locked_until < now())
        order by id asc
        limit ${this.batchSize}
        for update skip locked
      )
      returning *
    `.execute(this.options.db);

    let published = 0;
    // UPDATE ... RETURNING does not preserve the claim order.
    const claimed = rows.rows.toSorted((left, right) => Number(left.id) - Number(right.id));
    for (const row of claimed) {
      if (await this.deliver(row)) {
        published += 1;
      }
    }
    return published;
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.running;
  }

  private poll(): void {
    if (this.stopped) {
      return;
    }
    this.running = this.drain()
      .then(() => undefined)
      .catch((error: unknown) => {
        this.options.onError?.(asError(error));
      })
      .finally(() => {
        this.running = undefined;
        if (!this.stopped) {
          this.timer = setTimeout(() => this.poll(), this.pollIntervalMs);
        }
      });
  }

  private async deliver(row: OutboxRow): Promise<boolean> {
    let event: EventEnvelope;
    try {
      event = parseEvent(toEnvelope(row));
    } catch (error) {
      await this.deadLetter(row.id, asError(error).message);
      return false;
    }

    const consumers = this.options.registry.consumersFor(event.event_type);
    if (consumers.length === 0) {
      await this.markPublished(row.id);
      return true;
    }

    // A newer version of the same aggregate already landed: drop the stale one.
    if (await this.hasNewerPublished(event)) {
      await this.markPublished(row.id);
      return true;
    }

    for (const { consumer, handler } of consumers) {
      if (await this.processed(consumer, event.event_id)) {
        continue;
      }
      try {
        await handler(event);
      } catch (error) {
        await this.recordFailure(row.id, asError(error).message);
        return false;
      }
      await this.markProcessed(consumer, event.event_id);
    }

    await this.markPublished(row.id);
    return true;
  }

  private async processed(consumer: string, eventId: string): Promise<boolean> {
    const result = await sql<{ exists: boolean }>`
      select exists (
        select 1 from event_consumer_inbox
        where consumer = ${consumer} and event_id = ${eventId}
      ) as exists
    `.execute(this.options.db);
    return result.rows[0]?.exists ?? false;
  }

  private async markProcessed(consumer: string, eventId: string): Promise<void> {
    await sql`
      insert into event_consumer_inbox (consumer, event_id)
      values (${consumer}, ${eventId})
      on conflict (consumer, event_id) do nothing
    `.execute(this.options.db);
  }

  private async hasNewerPublished(event: EventEnvelope): Promise<boolean> {
    const result = await sql<{ exists: boolean }>`
      select exists (
        select 1 from outbox_events
        where event_type = ${event.event_type}
          and aggregate_type = ${event.aggregate_type}
          and aggregate_id = ${event.aggregate_id}
          and aggregate_version > ${event.aggregate_version}
          and status = 'published'
      ) as exists
    `.execute(this.options.db);
    return result.rows[0]?.exists ?? false;
  }

  private async markPublished(id: string): Promise<void> {
    await sql`
      update outbox_events
      set status = 'published', published_at = now(), error = '',
        locked_by = '', locked_until = null
      where id = ${id} and locked_by = ${this.workerId}
    `.execute(this.options.db);
  }

  private async recordFailure(id: string, message: string): Promise<void> {
    await sql`
      update outbox_events set
        attempts = attempts + 1,
        status = case when attempts + 1 >= ${this.maxAttempts} then 'dead_letter' else 'pending' end,
        error = ${message},
        locked_by = '', locked_until = null
      where id = ${id} and locked_by = ${this.workerId}
    `.execute(this.options.db);
  }

  private async deadLetter(id: string, message: string): Promise<void> {
    await sql`
      update outbox_events set status = 'dead_letter', attempts = attempts + 1, error = ${message},
        locked_by = '', locked_until = null
      where id = ${id} and locked_by = ${this.workerId}
    `.execute(this.options.db);
  }
}

function toEnvelope(row: OutboxRow): EventEnvelope {
  const namespaceId = row.namespace_id ?? row.space_id;
  const spaceId = row.space_id ?? row.namespace_id;
  return {
    event_id: row.event_id,
    event_type: row.event_type,
    event_version: row.event_version,
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    aggregate_version: Number(row.aggregate_version),
    org_id: row.org_id,
    ...(namespaceId === null ? {} : { namespace_id: namespaceId }),
    ...(spaceId === null ? {} : { space_id: spaceId }),
    occurred_at: row.occurred_at.toISOString(),
    trace_id: row.trace_id,
    payload: row.payload,
  };
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
