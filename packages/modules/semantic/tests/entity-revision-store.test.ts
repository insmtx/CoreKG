import { randomUUID } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import {
  ConsumerRegistry,
  OutboxPublisher,
  PostgresOutboxWriter,
  withTransaction,
  type Database,
  type IdempotentOutboxWriter,
} from "@corekg/framework";
import { GraphEventPublisher } from "../src/application/graph-event-publisher.js";
import type {
  AppendRevisionInput,
  EntityRevisionStorePort,
} from "../src/application/entity-revision-store.js";
import {
  isRecordedHit,
  recordedIntervalsOverlap,
  selectRevisions,
  validateEffectiveInterval,
  type RevisionRecord,
} from "../src/domain/revisions.js";
import { describeDb, useTestDb } from "./support/db.js";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";
const T2 = "2026-03-01T00:00:00.000Z";
const T3 = "2026-04-01T00:00:00.000Z";

/** Stage-0 fake: the PG adapter over fact_revisions/event_revisions lands in Task 1.4. */
class FakeRevisionStore implements EntityRevisionStorePort {
  readonly records: RevisionRecord[] = [];
  private nextId = 1;

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  async appendRevision(
    _trx: Transaction<Database>,
    input: AppendRevisionInput,
  ): Promise<RevisionRecord> {
    validateEffectiveInterval(input.effectiveFrom, input.effectiveTo ?? null);
    if (input.idempotencyKey !== undefined) {
      const duplicate = this.records.find(
        (r) =>
          r.orgId === input.orgId &&
          r.namespaceId === input.namespaceId &&
          r.targetType === input.targetType &&
          r.targetId === input.targetId &&
          r.idempotencyKey === input.idempotencyKey,
      );
      if (duplicate !== undefined) return duplicate;
    }
    const recordedAt = this.now();
    const siblings = this.records.filter(
      (r) =>
        r.orgId === input.orgId &&
        r.namespaceId === input.namespaceId &&
        r.targetType === input.targetType &&
        r.targetId === input.targetId,
    );
    for (const prior of siblings) {
      if (recordedIntervalsOverlap(prior.recordedAt, prior.supersededAt, recordedAt, null)) {
        // Same-timestamp supersede is legal ([a,b) touching); a later superseded_at is not.
        if (prior.supersededAt === null) prior.supersededAt = recordedAt;
        else throw new Error("recorded intervals must not overlap");
      }
    }
    const record: RevisionRecord = {
      id: this.nextId++,
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      targetType: input.targetType,
      targetId: input.targetId,
      version: siblings.reduce((max, r) => Math.max(max, r.version), 0) + 1,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
      value: input.value,
      changeKind: input.changeKind,
      actorId: input.actorId,
      eovId: input.eovId,
      reason: input.reason ?? "",
      recordedAt,
      supersededAt: null,
      ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
    };
    this.records.push(record);
    return record;
  }

  async current(input: {
    orgId: number;
    targetId: number;
    kind: "fact" | "event";
    at: string;
  }): Promise<RevisionRecord[]> {
    const current = this.records.filter(
      (r) =>
        r.orgId === input.orgId &&
        r.targetId === input.targetId &&
        r.targetType === input.kind &&
        r.supersededAt === null,
    );
    return selectRevisions(current, { asOf: input.at });
  }

  async asOf(input: {
    orgId: number;
    targetId: number;
    kind: "fact" | "event";
    asOf?: string;
    recordedAsOf?: string;
  }): Promise<RevisionRecord[]> {
    const scoped = this.records.filter(
      (r) =>
        r.orgId === input.orgId &&
        r.targetId === input.targetId &&
        r.targetType === input.kind,
    );
    // Absent recordedAsOf means current cognition (spec §6.3), i.e. "now".
    return selectRevisions(scoped, {
      ...(input.asOf === undefined ? {} : { asOf: input.asOf }),
      recordedAsOf: input.recordedAsOf ?? this.now(),
    });
  }
}

/** The fake ignores the transaction handle; pure tests pass a placeholder. */
const noTrx = {} as unknown as Transaction<Database>;

function appendInput(overrides: Partial<AppendRevisionInput> = {}): AppendRevisionInput {
  return {
    orgId: 1,
    namespaceId: 2,
    targetType: "fact",
    targetId: 10,
    effectiveFrom: T0,
    effectiveTo: null,
    value: { type: "string", value: "active" },
    changeKind: "publish",
    actorId: 5,
    eovId: 42,
    ...overrides,
  };
}

it("validates half-open effective intervals", () => {
  expect(() => validateEffectiveInterval(T0, null)).not.toThrow();
  expect(() => validateEffectiveInterval(T0, T1)).not.toThrow();
  expect(() => validateEffectiveInterval(T0, T0)).toThrow(/interval/i);
  expect(() => validateEffectiveInterval(T1, T0)).toThrow(/interval/i);
  expect(() => validateEffectiveInterval("yesterday", null)).toThrow();
  expect(() => validateEffectiveInterval(T0, "yesterday")).toThrow();
});

it("hits recorded intervals as [recorded_at, superseded_at)", () => {
  expect(isRecordedHit(T0, null, T0)).toBe(true);
  expect(isRecordedHit(T0, null, T2)).toBe(true);
  expect(isRecordedHit(T1, null, T0)).toBe(false);
  expect(isRecordedHit(T0, T2, T0)).toBe(true);
  expect(isRecordedHit(T0, T2, T2)).toBe(false);
  expect(isRecordedHit(T0, T2, T1)).toBe(true);
});

it("treats touching recorded intervals as non-overlapping", () => {
  expect(recordedIntervalsOverlap(T0, T1, T1, T2)).toBe(false);
  expect(recordedIntervalsOverlap(T0, T1, T0, T2)).toBe(true);
  expect(recordedIntervalsOverlap(T0, null, T1, null)).toBe(true);
  expect(recordedIntervalsOverlap(T0, T1, T2, T3)).toBe(false);
});

it("selects revisions by the dual-parameter intersection", () => {
  const base: RevisionRecord = {
    id: 1,
    orgId: 1,
    namespaceId: 2,
    targetType: "fact",
    targetId: 10,
    version: 1,
    effectiveFrom: T0,
    effectiveTo: T2,
    value: "v1",
    changeKind: "publish",
    actorId: 5,
    eovId: 42,
    reason: "",
    recordedAt: T0,
    supersededAt: T1,
  };
  const successor: RevisionRecord = {
    ...base,
    id: 2,
    version: 2,
    value: "v2",
    changeKind: "update",
    recordedAt: T1,
    supersededAt: null,
  };
  const records = [base, successor];
  // No filters: everything.
  expect(selectRevisions(records, {})).toEqual(records);
  // Recorded cognition at T0: only v1 was known; at T1: only v2.
  expect(selectRevisions(records, { recordedAsOf: T0 })).toEqual([base]);
  expect(selectRevisions(records, { recordedAsOf: T1 })).toEqual([successor]);
  // Effective time alone hits both (both cover [T0,T2)).
  expect(selectRevisions(records, { asOf: T0 })).toEqual(records);
  expect(selectRevisions(records, { asOf: T2 })).toEqual([]);
  // Intersection: what the system knew at T0 about reality at T0.
  expect(selectRevisions(records, { asOf: T0, recordedAsOf: T0 })).toEqual([base]);
  expect(selectRevisions(records, { asOf: T2, recordedAsOf: T0 })).toEqual([]);
});

it("appends revisions with monotonic versions and same-timestamp supersede", async () => {
  let clock = T0;
  const store = new FakeRevisionStore(() => clock);
  const first = await store.appendRevision(noTrx, appendInput());
  expect(first.version).toBe(1);
  expect(first.recordedAt).toBe(T0);
  expect(first.supersededAt).toBeNull();

  clock = T1;
  const second = await store.appendRevision(
    noTrx,
    appendInput({ changeKind: "update", value: "v2", effectiveFrom: T1 }),
  );
  expect(second.version).toBe(2);
  expect(first.supersededAt).toBe(T1);
  expect(second.supersededAt).toBeNull();
  // Recorded intervals touch at T1 but never overlap.
  expect(recordedIntervalsOverlap(first.recordedAt, first.supersededAt, second.recordedAt, null)).toBe(false);
});

it("returns the same revision for a repeated idempotency key", async () => {
  const store = new FakeRevisionStore(() => T0);
  const input = appendInput({ idempotencyKey: "patch-1" });
  const first = await store.appendRevision(noTrx, input);
  const again = await store.appendRevision(noTrx, input);
  expect(again).toEqual(first);
  expect(store.records).toHaveLength(1);
});

it("rejects invalid effective intervals on append", async () => {
  const store = new FakeRevisionStore(() => T0);
  await expect(
    store.appendRevision(noTrx, appendInput({ effectiveFrom: T1, effectiveTo: T0 })),
  ).rejects.toThrow(/interval/i);
  expect(store.records).toHaveLength(0);
});

it("scopes the idempotency key to org/namespace/target", async () => {
  const store = new FakeRevisionStore(() => T0);
  const input = appendInput({ idempotencyKey: "patch-1" });
  const first = await store.appendRevision(noTrx, input);
  // Same key, different org or namespace: a different write, not a replay.
  const otherOrg = await store.appendRevision(noTrx, { ...input, orgId: 9 });
  const otherNs = await store.appendRevision(noTrx, { ...input, namespaceId: 8 });
  expect(otherOrg.id).not.toBe(first.id);
  expect(otherNs.id).not.toBe(first.id);
  expect(store.records).toHaveLength(3);
});

it("same-instant supersede yields an empty recorded interval for the prior revision", async () => {
  const store = new FakeRevisionStore(() => T0);
  const first = await store.appendRevision(noTrx, appendInput());
  const second = await store.appendRevision(noTrx, appendInput({ changeKind: "update" }));
  // [T0, T0) is empty under half-open semantics: the prior belief is instantly gone.
  expect(first.supersededAt).toBe(T0);
  expect(isRecordedHit(first.recordedAt, first.supersededAt, T0)).toBe(false);
  expect(recordedIntervalsOverlap(first.recordedAt, first.supersededAt, second.recordedAt, null)).toBe(false);
  expect(await store.current({ orgId: 1, targetId: 10, kind: "fact", at: T0 })).toEqual([second]);
});

it("validates both query timestamps of selectRevisions, even with no records", () => {
  const record: RevisionRecord = {
    id: 1,
    orgId: 1,
    namespaceId: 2,
    targetType: "fact",
    targetId: 10,
    version: 1,
    effectiveFrom: T0,
    effectiveTo: null,
    value: "v1",
    changeKind: "publish",
    actorId: 5,
    eovId: 42,
    reason: "",
    recordedAt: T0,
    supersededAt: null,
  };
  expect(() => selectRevisions([record], { asOf: "yesterday" })).toThrow(/invalid timestamp/i);
  expect(() => selectRevisions([record], { recordedAsOf: "yesterday" })).toThrow(/invalid timestamp/i);
  expect(() => selectRevisions([], { asOf: "yesterday" })).toThrow(/invalid timestamp/i);
  expect(() => selectRevisions([], { recordedAsOf: "yesterday" })).toThrow(/invalid timestamp/i);
});

it("publish delegates to the injected idempotent outbox writer", async () => {
  const calls: EventEnvelope[] = [];
  const fake: IdempotentOutboxWriter = {
    append: async () => {},
    appendIdempotent: async (_trx, event) => {
      calls.push(event);
      return calls.length === 1;
    },
  };
  const publisher = new GraphEventPublisher(fake);
  const event = factUpdatedEvent();
  expect(await publisher.publish(noTrx, event)).toBe(true);
  expect(await publisher.publish(noTrx, event)).toBe(false);
  expect(calls).toEqual([event, event]);
});

it("answers current cognition with half-open effective boundaries", async () => {
  const store = new FakeRevisionStore(() => T0);
  await store.appendRevision(noTrx, appendInput({ effectiveFrom: T1, effectiveTo: T2 }));
  const at = (t: string) => store.current({ orgId: 1, targetId: 10, kind: "fact", at: t });
  expect(await at(T0)).toEqual([]);
  expect(await at(T1)).toHaveLength(1); // [from, to): from is inclusive
  expect(await at(T2)).toEqual([]); // to is exclusive
  // Other org / kind / target never leak.
  expect(await store.current({ orgId: 9, targetId: 10, kind: "fact", at: T1 })).toEqual([]);
  expect(await store.current({ orgId: 1, targetId: 10, kind: "event", at: T1 })).toEqual([]);
});

it("answers as_of / recorded_as_of across superseded revisions", async () => {
  let clock = T0;
  const store = new FakeRevisionStore(() => clock);
  await store.appendRevision(noTrx, appendInput({ effectiveFrom: T0, effectiveTo: T2 }));
  clock = T1;
  await store.appendRevision(
    noTrx,
    appendInput({ changeKind: "update", value: "v2", effectiveFrom: T1, effectiveTo: T3 }),
  );
  // Current cognition at T1: only the successor revision.
  const now = await store.asOf({ orgId: 1, targetId: 10, kind: "fact", asOf: T1 });
  expect(now.map((r) => r.version)).toEqual([2]);
  // What the system knew at T0 about reality at T0: the original revision.
  const past = await store.asOf({ orgId: 1, targetId: 10, kind: "fact", asOf: T0, recordedAsOf: T0 });
  expect(past.map((r) => r.version)).toEqual([1]);
  // At T0 the system did not yet know the successor.
  expect(await store.asOf({ orgId: 1, targetId: 10, kind: "fact", asOf: T2, recordedAsOf: T0 })).toEqual([]);
  // recorded_as_of alone returns the cognition of that moment regardless of validity.
  expect((await store.asOf({ orgId: 1, targetId: 10, kind: "fact", recordedAsOf: T0 })).map((r) => r.version)).toEqual([1]);
});

function factUpdatedEvent(overrides: Partial<EventEnvelope> = {}): EventEnvelope {
  return {
    event_id: `evt-${randomUUID()}`,
    event_type: "fact.updated",
    event_version: 1,
    aggregate_type: "fact",
    aggregate_id: "10",
    aggregate_version: 2,
    org_id: "1",
    namespace_id: "2",
    occurred_at: T1,
    trace_id: "trace-revision-test",
    payload: { fact_id: "10", version: 2, change_kind: "update" },
    ...overrides,
  };
}

describeDb("GraphEventPublisher (transactional outbox)", () => {
  const getDb = useTestDb();

  async function outboxCount(db: ReturnType<typeof getDb>, eventId: string): Promise<number> {
    const result = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events where event_id = ${eventId}
    `.execute(db);
    return Number(result.rows[0]!.n);
  }

  /** Waits until another backend is blocked on a lock inside an outbox insert. */
  async function waitForOutboxLock(db: ReturnType<typeof getDb>): Promise<void> {
    for (let attempt = 0; attempt < 160; attempt += 1) {
      const result = await sql<{ n: string }>`
        select count(*)::text as n from pg_stat_activity
        where wait_event_type = 'Lock'
          and query ilike '%outbox_events%'
          and pid <> pg_backend_pid()
      `.execute(db);
      if (Number(result.rows[0]!.n) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("racing transaction never blocked on the outbox insert");
  }

  it("commits the business write and the event in one transaction", async () => {
    const db = getDb();
    const publisher = new GraphEventPublisher(new PostgresOutboxWriter());
    const event = factUpdatedEvent();
    const publicId = randomUUID().replaceAll("-", "").slice(0, 12);
    await withTransaction(db, async (trx) => {
      await sql`insert into organizations (public_id, name) values (${publicId}, 'biz')`.execute(trx);
      expect(await publisher.publish(trx, event)).toBe(true);
    });
    expect(await outboxCount(db, event.event_id)).toBe(1);
    const org = await sql<{ n: string }>`
      select count(*)::text as n from organizations where public_id = ${publicId}
    `.execute(db);
    expect(Number(org.rows[0]!.n)).toBe(1);
  });

  it("rolls back the event with the business write", async () => {
    const db = getDb();
    const publisher = new GraphEventPublisher(new PostgresOutboxWriter());
    const event = factUpdatedEvent();
    const publicId = randomUUID().replaceAll("-", "").slice(0, 12);
    await expect(
      withTransaction(db, async (trx) => {
        await sql`insert into organizations (public_id, name) values (${publicId}, 'biz')`.execute(trx);
        await publisher.publish(trx, event);
        throw new Error("business failure");
      }),
    ).rejects.toThrow("business failure");
    expect(await outboxCount(db, event.event_id)).toBe(0);
    const org = await sql<{ n: string }>`
      select count(*)::text as n from organizations where public_id = ${publicId}
    `.execute(db);
    expect(Number(org.rows[0]!.n)).toBe(0);
  });

  it("does not double-append the same event id within or across transactions", async () => {
    const db = getDb();
    const publisher = new GraphEventPublisher(new PostgresOutboxWriter());
    const event = factUpdatedEvent();
    await withTransaction(db, async (trx) => {
      expect(await publisher.publish(trx, event)).toBe(true);
      expect(await publisher.publish(trx, event)).toBe(false);
    });
    await withTransaction(db, async (trx) => {
      expect(await publisher.publish(trx, event)).toBe(false);
    });
    expect(await outboxCount(db, event.event_id)).toBe(1);
  });

  it("a raced duplicate publish is a no-op and keeps the loser transaction usable", async () => {
    const db = getDb();
    const publisher = new GraphEventPublisher(new PostgresOutboxWriter());
    const event = factUpdatedEvent();
    const publicId = randomUUID().replaceAll("-", "").slice(0, 12);

    let releaseTx1!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseTx1 = resolve;
    });
    let tx1Inserted!: () => void;
    const inserted = new Promise<void>((resolve) => {
      tx1Inserted = resolve;
    });
    // tx1 inserts the event and holds the transaction open (uncommitted).
    const tx1 = withTransaction(db, async (trx) => {
      expect(await publisher.publish(trx, event)).toBe(true);
      tx1Inserted();
      await held;
    });
    await inserted;

    // tx2 races the same event id on another connection; ON CONFLICT waits on
    // tx1's uncommitted tuple, then must see a no-op, not an aborted transaction.
    const tx2 = withTransaction(db, async (trx) => {
      const published = await publisher.publish(trx, event);
      await sql`
        insert into organizations (public_id, name) values (${publicId}, 'loser-biz')
      `.execute(trx);
      return published;
    });
    await waitForOutboxLock(db);
    releaseTx1();
    await tx1;
    expect(await tx2).toBe(false);
    expect(await outboxCount(db, event.event_id)).toBe(1);
    const org = await sql<{ n: string }>`
      select count(*)::text as n from organizations where public_id = ${publicId}
    `.execute(db);
    expect(Number(org.rows[0]!.n)).toBe(1);
  }, 15_000);

  it("rejects an event whose payload fails its contract", async () => {
    const db = getDb();
    const publisher = new GraphEventPublisher(new PostgresOutboxWriter());
    const event = factUpdatedEvent({ payload: { fact_id: 10 } });
    await expect(
      withTransaction(db, (trx) => publisher.publish(trx, event)),
    ).rejects.toThrow();
    expect(await outboxCount(db, event.event_id)).toBe(0);
  });

  it("delivers once to an idempotent consumer even on redelivery", async () => {
    const db = getDb();
    // Earlier tests in this file left pending rows in the shared schema.
    await sql`update outbox_events set status = 'published' where status = 'pending'`.execute(db);
    const publisher = new GraphEventPublisher(new PostgresOutboxWriter());
    const event = factUpdatedEvent();
    await withTransaction(db, (trx) => publisher.publish(trx, event));

    let calls = 0;
    const registry = new ConsumerRegistry();
    registry.register("fact.updated", "revision-test-consumer", async () => {
      calls += 1;
    });
    const outbox = new OutboxPublisher({ db, registry });
    expect(await outbox.drain()).toBe(1);
    expect(calls).toBe(1);
    expect(await outbox.drain()).toBe(0);
    expect(calls).toBe(1);

    // Simulate a lease-expiry redelivery of the same row: inbox dedupe holds.
    await sql`
      update outbox_events set status = 'pending', locked_by = '', locked_until = null
      where event_id = ${event.event_id}
    `.execute(db);
    expect(await outbox.drain()).toBe(1);
    expect(calls).toBe(1);
  });
});
