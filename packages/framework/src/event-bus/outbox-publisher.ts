import { parseEvent, type EventEnvelope } from "@corekg/contracts";
import { sql, type Transaction } from "kysely";
import type { Database, Db } from "../db/client.js";
import type { ConsumerRegistry } from "./consumer-registry.js";

export interface OutboxWriter {
  /** Must run in the same transaction as the business write. */
  append(trx: Transaction<Database>, event: EventEnvelope): Promise<void>;
}

/** Validates the event against its schema, then appends it to the outbox. */
export class PostgresOutboxWriter implements OutboxWriter {
  async append(trx: Transaction<Database>, event: EventEnvelope): Promise<void> {
    const parsed = parseEvent(event);
    await sql`
      insert into outbox_events (
        event_id, event_type, event_version, aggregate_type, aggregate_id,
        aggregate_version, org_id, space_id, payload, occurred_at, trace_id
      ) values (
        ${parsed.event_id}, ${parsed.event_type}, ${parsed.event_version},
        ${parsed.aggregate_type}, ${parsed.aggregate_id}, ${parsed.aggregate_version},
        ${parsed.org_id}, ${parsed.space_id}, ${JSON.stringify(parsed.payload)}::jsonb,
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
  space_id: string;
  payload: unknown;
  occurred_at: Date;
  trace_id: string;
}

/**
 * Polls pending outbox rows and hands them to in-process consumers.
 * A failing row stays pending and dead-letters after maxAttempts; a consumer
 * position only advances after its handler succeeds.
 */
export class OutboxPublisher {
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly lastVersions = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(private readonly options: OutboxPublisherOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 200;
    this.batchSize = options.batchSize ?? 100;
    this.maxAttempts = options.maxAttempts ?? 5;
  }

  /** Processes one batch; returns how many rows were marked published. */
  async drain(): Promise<number> {
    const rows = await sql<OutboxRow>`
      select * from outbox_events
      where status = 'pending'
      order by id asc
      limit ${this.batchSize}
    `.execute(this.options.db);

    let published = 0;
    for (const row of rows.rows) {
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

    const id = Number(row.id);
    for (const { consumer, handler } of consumers) {
      if (id <= (await this.position(consumer, event.event_type))) {
        continue;
      }

      const versionKey = `${consumer}:${event.aggregate_type}:${event.aggregate_id}`;
      const lastVersion = this.lastVersions.get(versionKey);
      if (lastVersion !== undefined && event.aggregate_version <= lastVersion) {
        await this.advance(consumer, event.event_type, id);
        continue;
      }

      try {
        await handler(event);
      } catch (error) {
        await this.recordFailure(row.id, asError(error).message);
        return false;
      }
      this.lastVersions.set(versionKey, event.aggregate_version);
      await this.advance(consumer, event.event_type, id);
    }

    await this.markPublished(row.id);
    return true;
  }

  private async position(consumer: string, eventType: string): Promise<number> {
    const result = await sql<{ last_sequence: string }>`
      select last_sequence from event_consumers
      where consumer = ${consumer} and event_type = ${eventType}
    `.execute(this.options.db);
    return result.rows[0] === undefined ? 0 : Number(result.rows[0].last_sequence);
  }

  private async advance(consumer: string, eventType: string, sequence: number): Promise<void> {
    await sql`
      insert into event_consumers (consumer, event_type, last_sequence, updated_at)
      values (${consumer}, ${eventType}, ${sequence}, now())
      on conflict (consumer, event_type) do update set
        last_sequence = greatest(event_consumers.last_sequence, excluded.last_sequence),
        updated_at = now()
    `.execute(this.options.db);
  }

  private async markPublished(id: string): Promise<void> {
    await sql`
      update outbox_events
      set status = 'published', published_at = now(), error = ''
      where id = ${id}
    `.execute(this.options.db);
  }

  private async recordFailure(id: string, message: string): Promise<void> {
    await sql`
      update outbox_events set
        attempts = attempts + 1,
        status = case when attempts + 1 >= ${this.maxAttempts} then 'dead_letter' else 'pending' end,
        error = ${message}
      where id = ${id}
    `.execute(this.options.db);
  }

  private async deadLetter(id: string, message: string): Promise<void> {
    await sql`
      update outbox_events set status = 'dead_letter', attempts = attempts + 1, error = ${message}
      where id = ${id}
    `.execute(this.options.db);
  }
}

function toEnvelope(row: OutboxRow): EventEnvelope {
  return {
    event_id: row.event_id,
    event_type: row.event_type,
    event_version: row.event_version,
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    aggregate_version: Number(row.aggregate_version),
    org_id: row.org_id,
    space_id: row.space_id,
    occurred_at: row.occurred_at.toISOString(),
    trace_id: row.trace_id,
    payload: row.payload,
  };
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
