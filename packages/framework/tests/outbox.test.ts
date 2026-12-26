import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import {
  ConsumerRegistry,
  createDb,
  destroyDb,
  PostgresOutboxWriter,
  OutboxPublisher,
  runMigrations,
  type Db,
} from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `outbox_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../..");

function event(overrides: Partial<EventEnvelope> = {}): EventEnvelope {
  return {
    event_id: `evt-${randomUUID()}`,
    event_type: "document.uploaded",
    event_version: 1,
    aggregate_type: "document",
    aggregate_id: "42",
    aggregate_version: 1,
    org_id: "1",
    namespace_id: "2",
    occurred_at: new Date().toISOString(),
    trace_id: "trace-1",
    payload: { document_id: "42", version_id: "99", content_hash: "abc" },
    ...overrides,
  };
}

describe.skipIf(!url)("outbox publisher", () => {
  let db: Db;
  let writer: PostgresOutboxWriter;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    writer = new PostgresOutboxWriter();
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  beforeEach(async () => {
    await sql`truncate outbox_events, event_consumer_inbox`.execute(db);
  });

  async function append(ev: EventEnvelope): Promise<void> {
    await db.transaction().execute((trx) => writer.append(trx, ev));
  }

  async function rowOf(
    eventId: string,
  ): Promise<{
    status: string;
    attempts: number;
    namespace_id: string | null;
  }> {
    const result = await sql<{
      status: string;
      attempts: number;
      namespace_id: string | null;
    }>`
      select status, attempts, namespace_id from outbox_events where event_id = ${eventId}
    `.execute(db);
    return result.rows[0]!;
  }

  it("publishes a pending event to its registered consumer", async () => {
    const handled: string[] = [];
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      handled.push(ev.event_id);
    });
    const publisher = new OutboxPublisher({ db, registry });
    const ev = event();

    await append(ev);
    expect(await publisher.drain()).toBe(1);
    expect(handled).toEqual([ev.event_id]);
    expect(await rowOf(ev.event_id)).toMatchObject({
      status: "published",
      namespace_id: "2",
    });
  });

  it("appendIdempotent dedupes by event id without aborting the transaction", async () => {
    const ev = event();
    const publicId = randomUUID().replaceAll("-", "").slice(0, 12);
    await db.transaction().execute(async (trx) => {
      expect(await writer.appendIdempotent(trx, ev)).toBe(true);
      expect(await writer.appendIdempotent(trx, ev)).toBe(false);
      // A duplicate must leave the caller transaction usable (no 25P02).
      await sql`
        insert into organizations (public_id, name) values (${publicId}, 'after-duplicate')
      `.execute(trx);
    });
    const outbox = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events where event_id = ${ev.event_id}
    `.execute(db);
    expect(Number(outbox.rows[0]!.n)).toBe(1);
    const org = await sql<{ n: string }>`
      select count(*)::text as n from organizations where public_id = ${publicId}
    `.execute(db);
    expect(Number(org.rows[0]!.n)).toBe(1);
  });

  it("delivers pending events left behind before a restart", async () => {
    const handled: string[] = [];
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      handled.push(ev.event_id);
    });
    const ev = event();
    await append(ev);

    // A publisher that starts later still finds the pending row.
    const restarted = new OutboxPublisher({ db, registry });
    expect(await restarted.drain()).toBe(1);
    expect(handled).toEqual([ev.event_id]);
  });

  it("does not deliver an event twice", async () => {
    const handled: string[] = [];
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      handled.push(ev.event_id);
    });
    const publisher = new OutboxPublisher({ db, registry });
    await append(event());

    expect(await publisher.drain()).toBe(1);
    expect(await publisher.drain()).toBe(0);
    expect(handled).toHaveLength(1);
  });

  it("drops an older aggregate version after a newer one", async () => {
    const versions: number[] = [];
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      versions.push(ev.aggregate_version);
    });
    const publisher = new OutboxPublisher({ db, registry });

    await append(event({ aggregate_version: 2 }));
    await append(event({ aggregate_version: 1 }));

    expect(await publisher.drain()).toBe(2);
    expect(versions).toEqual([2]);
  });

  it("delivers an earlier failed event after a later event of the same type succeeds", async () => {
    const handled: string[] = [];
    let failures = 0;
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      if (ev.event_id === "first" && failures === 0) {
        failures += 1;
        throw new Error("transient");
      }
      handled.push(ev.event_id);
    });
    const publisher = new OutboxPublisher({ db, registry });
    await append(event({ event_id: "first" }));
    await append(event({ event_id: "second" }));

    expect(await publisher.drain()).toBe(1);
    expect(handled).toEqual(["second"]);
    expect(await rowOf("first")).toMatchObject({ status: "pending", attempts: 1 });

    expect(await publisher.drain()).toBe(1);
    expect(handled).toEqual(["second", "first"]);
    expect((await rowOf("first")).status).toBe("published");
  });

  it("delivers distinct event types at the same aggregate version", async () => {
    const handled: string[] = [];
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      handled.push(ev.event_type);
    });
    registry.register("document.parsed", "indexer", async (ev) => {
      handled.push(ev.event_type);
    });
    const publisher = new OutboxPublisher({ db, registry });
    await append(event({ event_id: "uploaded" }));
    await append(
      event({
        event_id: "parsed",
        event_type: "document.parsed",
        payload: {
          kind: "text",
          document_id: "42",
          version_id: "99",
          ir_version: "1.0",
          block_count: 3,
        },
      }),
    );

    expect(await publisher.drain()).toBe(2);
    expect(handled).toEqual(["document.uploaded", "document.parsed"]);
  });

  it("runs one handler when two publishers drain concurrently", async () => {
    let calls = 0;
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const first = new OutboxPublisher({ db, registry, workerId: "p1" });
    const second = new OutboxPublisher({ db, registry, workerId: "p2" });
    await append(event());

    await Promise.all([first.drain(), second.drain()]);

    expect(calls).toBe(1);
  });

  it("recovers a row whose publisher claim expired", async () => {
    const handled: string[] = [];
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      handled.push(ev.event_id);
    });
    const ev = event();
    await append(ev);
    await sql`
      update outbox_events set locked_by = 'dead', locked_until = now() - interval '1 second'
    `.execute(db);

    expect(await new OutboxPublisher({ db, registry }).drain()).toBe(1);
    expect(handled).toEqual([ev.event_id]);
  });

  it("keeps a failing event pending and dead-letters it after max attempts", async () => {
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async () => {
      throw new Error("projection down");
    });
    const publisher = new OutboxPublisher({ db, registry, maxAttempts: 2 });
    const ev = event();
    await append(ev);

    expect(await publisher.drain()).toBe(0);
    expect(await rowOf(ev.event_id)).toMatchObject({ status: "pending", attempts: 1 });

    expect(await publisher.drain()).toBe(0);
    expect(await rowOf(ev.event_id)).toMatchObject({ status: "dead_letter", attempts: 2 });
  });

  it("dead-letters an event whose payload does not match its schema", async () => {
    const handled: string[] = [];
    const registry = new ConsumerRegistry();
    registry.register("document.uploaded", "indexer", async (ev) => {
      handled.push(ev.event_id);
    });
    const publisher = new OutboxPublisher({ db, registry });

    await sql`
      insert into outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload)
      values ('broken-1', 'document.exploded', 'document', 42, '{}'::jsonb)
    `.execute(db);

    expect(await publisher.drain()).toBe(0);
    expect((await rowOf("broken-1")).status).toBe("dead_letter");
    expect(handled).toHaveLength(0);
  });

  it("refuses to write an event that fails schema validation", async () => {
    await expect(
      append(
        event({
          payload: { document_id: 42 },
        }),
      ),
    ).rejects.toThrow();

    const count = await sql<{ count: string }>`
      select count(*)::text as count from outbox_events
    `.execute(db);
    expect(count.rows[0]!.count).toBe("0");
  });
});
