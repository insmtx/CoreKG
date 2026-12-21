import { createHash } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId, type Job } from "@corekg/framework";
import type { CatalogServicePort, DataClass, RetentionPolicyValue } from "@corekg/catalog";
import type { SensitivityLevel } from "@corekg/permission";
import {
  MEMORY_COMPACTION_JOB_TYPE,
  MEMORY_COMPACTION_QUEUE,
  MemoryCompactionService,
  PostgresMemoryRepository,
  createMemoryCompactionHandler,
  retentionClassFor,
  type MemoryCompactionInput,
  type MemoryCompactionResult,
  type MemoryCompactionRunner,
  type MemoryRepository,
  type MemoryScopeType,
  type MemoryType,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

const DAY = 86_400_000;
const NOW = new Date("2026-06-15T12:00:00.000Z");

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

const dims = (count: number): string =>
  `[${Array.from({ length: count }, () => 0.01).join(",")}]`;

const C1 = "hiked the coast trail";
const C2 = "brewed a pour-over";
const C3 = "shared a home address";

interface RowSpec {
  memoryType: MemoryType;
  content: string;
  ageDays: number;
  scopeType?: MemoryScopeType;
  userId?: number;
  agentId?: number;
  nsId?: number;
  importance?: number;
  confidence?: number;
  sensitivity?: SensitivityLevel;
  lastAccessedDaysAgo?: number;
  /** Positive = expires_at that many days in the past (explicit expiry). */
  expiresDaysAgo?: number;
  status?: "active" | "superseded" | "archived" | "forgotten";
}

interface InsertedRow {
  id: number;
  publicId: string;
  contentHash: string;
}

describeDb("memory compaction", () => {
  const db = useTestDb();

  /** Defaults keep every class long-lived so tests trigger rules explicitly. */
  function catalogFake(
    overrides: Partial<Record<DataClass, { retainDays: number; deleteMode: "soft_then_purge" | "tombstone_only" }>> = {},
  ): CatalogServicePort {
    return {
      async resolveRetention(input: { orgId: number; namespaceId: number; dataClass: DataClass }): Promise<RetentionPolicyValue> {
        const policy = overrides[input.dataClass] ?? { retainDays: 3650, deleteMode: "soft_then_purge" as const };
        return { dataClass: input.dataClass, ...policy, source: "platform" as const };
      },
    } as unknown as CatalogServicePort;
  }

  async function fixture() {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'CompactAcme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const users = await sql<{ id: string }>`
      insert into users (public_id, org_id, email)
      values (${createId()}, ${orgId}, ${`${createId()}@c.test`}),
             (${createId()}, ${orgId}, ${`${createId()}@c2.test`}),
             (${createId()}, ${orgId}, ${`${createId()}@c3.test`})
      returning id
    `.execute(db());
    const userIds: [number, number, number] = [
      Number(users.rows[0]?.id),
      Number(users.rows[1]?.id),
      Number(users.rows[2]?.id),
    ];
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'compact-ns') returning id
    `.execute(db());
    const namespaceId = Number(ns.rows[0]?.id);
    const agent = await sql<{ id: string }>`
      insert into agents (public_id, org_id, namespace_id, name, status, created_by)
      values (${createId()}, ${orgId}, ${namespaceId}, 'compact-agent', 'active', ${userIds[0]})
      returning id
    `.execute(db());
    const agentId = Number(agent.rows[0]?.id);

    async function insert(spec: RowSpec): Promise<InsertedRow> {
      const scopeType = spec.scopeType ?? "user";
      const subjectUserId =
        scopeType === "user" || scopeType === "user_agent" ? (spec.userId ?? userIds[0]) : null;
      const subjectAgentId =
        scopeType === "agent" || scopeType === "user_agent" ? (spec.agentId ?? agentId) : null;
      const nsId = scopeType === "namespace" ? (spec.nsId ?? namespaceId) : 0;
      const publicId = createId();
      const contentHash = sha256(spec.content);
      const item = await sql<{ id: string }>`
        insert into memory_items (
          public_id, org_id, namespace_id, scope_type, subject_user_id, subject_agent_id,
          memory_type, content, content_hash, importance, confidence, sensitivity,
          provenance, valid_from, last_accessed_at, expires_at, retention_class, status,
          created_by, created_at, updated_at
        ) values (
          ${publicId}, ${orgId}, ${nsId}, ${scopeType}, ${subjectUserId}, ${subjectAgentId},
          ${spec.memoryType}, ${spec.content}, ${contentHash},
          ${spec.importance ?? 0.5}, ${spec.confidence ?? 0.5}, ${spec.sensitivity ?? "internal"},
          '{}'::jsonb, ${new Date(NOW.getTime() - spec.ageDays * DAY)},
          ${spec.lastAccessedDaysAgo === undefined ? null : new Date(NOW.getTime() - spec.lastAccessedDaysAgo * DAY)},
          ${spec.expiresDaysAgo === undefined ? null : new Date(NOW.getTime() - spec.expiresDaysAgo * DAY)},
          ${retentionClassFor({ scopeType, memoryType: spec.memoryType })}, ${spec.status ?? "active"},
          0, ${new Date(NOW.getTime() - spec.ageDays * DAY)}, ${new Date(NOW.getTime() - spec.ageDays * DAY)}
        )
        returning id
      `.execute(db());
      const id = Number(item.rows[0]?.id);
      const version = await sql<{ id: string }>`
        insert into memory_versions (
          public_id, memory_id, version_no, content, content_hash,
          importance, confidence, sensitivity, provenance, status, created_by
        ) values (
          ${createId()}, ${id}, 1, ${spec.content}, ${contentHash},
          ${spec.importance ?? 0.5}, ${spec.confidence ?? 0.5}, ${spec.sensitivity ?? "internal"},
          '{}'::jsonb, 'active', 0
        )
        returning id
      `.execute(db());
      await sql`
        update memory_items set current_version_id = ${Number(version.rows[0]?.id)} where id = ${id}
      `.execute(db());
      return { id, publicId, contentHash };
    }

    const rowsWhere = async (where: string) =>
      (await sql`select * from memory_items where org_id = ${orgId} and ${sql.raw(where)}`.execute(db())).rows as Array<Record<string, unknown>>;

    const service = (opts: { catalog?: CatalogServicePort; repository?: MemoryRepository } = {}) =>
      new MemoryCompactionService({
        db: db(),
        repository: opts.repository ?? new PostgresMemoryRepository(db()),
        catalog: opts.catalog ?? catalogFake(),
      });

    const outboxPayloads = async (eventType: string) =>
      (await sql<{ payload: Record<string, unknown> }>`
        select payload from outbox_events
        where org_id = ${orgId} and event_type = ${eventType}
      `.execute(db())).rows.map((r) => r.payload);

    return { orgId, userIds, namespaceId, agentId, insert, rowsWhere, service, outboxPayloads };
  }

  it("merges old same-scope episodic items into one summary and is idempotent", async () => {
    const f = await fixture();
    const m1 = await f.insert({ memoryType: "episodic", content: C1, ageDays: 45, importance: 0.5 });
    const m2 = await f.insert({ memoryType: "episodic", content: C2, ageDays: 44, importance: 0.4 });
    const m3 = await f.insert({
      memoryType: "episodic",
      content: C3,
      ageDays: 43,
      importance: 0.6,
      sensitivity: "confidential",
    });
    const fresh = await f.insert({
      memoryType: "episodic",
      content: "mentioned a new coffee shop",
      ageDays: 2,
      importance: 0.9,
    });

    const result = await f.service().run({ orgId: f.orgId, now: NOW });
    expect(result).toEqual({ summarized: 1, decayed: 0, archived: 0, forgotten: 0 });

    const summaries = await f.rowsWhere("memory_type = 'summary' and status = 'active'");
    expect(summaries).toHaveLength(1);
    const summary = summaries[0]!;
    const summaryId = Number(summary["id"]);
    expect(summary["content"]).toBe(`${C1}\n${C2}\n${C3}`);
    expect(summary["sensitivity"]).toBe("confidential");
    expect(Number(summary["importance"])).toBeCloseTo(0.5, 4);
    expect(Number(summary["confidence"])).toBeCloseTo(0.5, 4);
    expect(summary["retention_class"]).toBe("memory_summary");
    expect((summary["provenance"] as Record<string, unknown>)["source"]).toBe("compaction");
    expect((summary["provenance"] as Record<string, unknown>)["merged_memory_ids"]).toEqual([
      m1.publicId,
      m2.publicId,
      m3.publicId,
    ]);

    const merged = await f.rowsWhere(`id in (${m1.id}, ${m2.id}, ${m3.id})`);
    expect(merged).toHaveLength(3);
    for (const row of merged) {
      expect(row["status"]).toBe("superseded");
      expect(Number(row["superseded_by_id"])).toBe(summaryId);
      expect((row["valid_to"] as Date).getTime()).toBe(NOW.getTime());
      expect((row["updated_at"] as Date).getTime()).toBe(NOW.getTime());
    }
    const versions = await sql<{ status: string }>`
      select v.status from memory_versions v
      join memory_items i on i.id = v.memory_id
      where i.id = any(array[${m1.id}, ${m2.id}, ${m3.id}]::bigint[])
    `.execute(db());
    expect(versions.rows.map((v) => v.status)).toEqual(["superseded", "superseded", "superseded"]);

    // Fresh high-importance item untouched.
    const untouched = await f.rowsWhere(`id = ${fresh.id}`);
    expect(untouched[0]?.["status"]).toBe("active");
    expect(Number(untouched[0]?.["importance"])).toBe(0.9);

    // Summary version row exists (active, version 1).
    const summaryVersions = await sql<{ version_no: number; status: string }>`
      select version_no, status from memory_versions where memory_id = ${summaryId}
    `.execute(db());
    expect(summaryVersions.rows).toEqual([{ version_no: 1, status: "active" }]);

    // Events: written for summary, corrected per merged member; metadata only.
    const written = await f.outboxPayloads("memory.item.written");
    expect(written).toHaveLength(1);
    expect(Object.keys(written[0] ?? {}).sort()).toEqual([
      "content_hash",
      "memory_id",
      "memory_type",
      "scope_type",
      "status",
      "version_no",
    ]);
    expect(written[0]?.["memory_id"]).toBe(String(summaryId));
    expect(written[0]?.["status"]).toBe("active");
    expect(written[0]?.["version_no"]).toBe(1);
    const corrected = await f.outboxPayloads("memory.item.corrected");
    expect(corrected).toHaveLength(3);
    for (const payload of corrected) {
      expect(payload["status"]).toBe("superseded");
      expect(payload["version_no"]).toBe(1);
    }
    const auditBlob = (
      await sql<{ before: string | null; after: string | null }>`
        select "before"::text as before, "after"::text as after from audit_logs
        where org_id = ${f.orgId}
      `.execute(db())
    ).rows.map((r) => `${r.before ?? ""}${r.after ?? ""}`).join("|");
    for (const content of [C1, C2, C3]) {
      expect(auditBlob).not.toContain(content);
    }
    const outboxBlob = JSON.stringify(await f.outboxPayloads("memory.item.written")) +
      JSON.stringify(await f.outboxPayloads("memory.item.corrected"));
    for (const content of [C1, C2, C3]) {
      expect(outboxBlob).not.toContain(content);
    }
    expect(
      (await sql`select 1 as one from audit_logs where org_id = ${f.orgId} and action = 'memory.item.summarized'`.execute(db())).rows,
    ).toHaveLength(1);
    // Outbox occurred_at follows the sweep clock, not wall time.
    const writtenAt = await sql<{ occurred_at: Date }>`
      select occurred_at from outbox_events
      where org_id = ${f.orgId} and event_type = 'memory.item.written'
    `.execute(db());
    expect((writtenAt.rows[0]?.occurred_at as Date).getTime()).toBe(NOW.getTime());

    // Repeated run never merges again nor duplicates the summary.
    const second = await f.service().run({ orgId: f.orgId, now: NOW });
    expect(second).toEqual({ summarized: 0, decayed: 0, archived: 0, forgotten: 0 });
    expect(await f.rowsWhere("memory_type = 'summary' and status = 'active'")).toHaveLength(1);
  });

  it("never merges or decays semantic/procedural rows by time", async () => {
    const f = await fixture();
    const s1 = await f.insert({ memoryType: "semantic", content: "user works at acme", ageDays: 100, importance: 0.1, userId: f.userIds[0] });
    const s2 = await f.insert({ memoryType: "semantic", content: "user prefers metric units", ageDays: 101, importance: 0.1, userId: f.userIds[0] });
    const p1 = await f.insert({ memoryType: "procedural", content: "deploy runs make check", ageDays: 102, importance: 0.05, userId: f.userIds[1] });
    const p2 = await f.insert({ memoryType: "procedural", content: "tests need TEST_DATABASE_URL", ageDays: 103, importance: 0.05, userId: f.userIds[1] });

    const result = await f.service().run({ orgId: f.orgId, now: NOW });
    expect(result).toEqual({ summarized: 0, decayed: 0, archived: 0, forgotten: 0 });
    for (const row of [s1, s2, p1, p2]) {
      const items = await f.rowsWhere(`id = ${row.id}`);
      expect(items[0]?.["status"]).toBe("active");
      expect(Number(items[0]?.["importance"])).toBe(row === s1 || row === s2 ? 0.1 : 0.05);
    }
  });

  it("decays idle episodic/summary rows and archives sub-threshold ones", async () => {
    const f = await fixture();
    const e1 = await f.insert({ memoryType: "episodic", content: "old trip story", ageDays: 100, importance: 0.5, confidence: 0.5, userId: f.userIds[0] });
    const e2 = await f.insert({ memoryType: "episodic", content: "old low-value story", ageDays: 120, importance: 0.15, confidence: 0.5, userId: f.userIds[1] });
    const s1 = await f.insert({ memoryType: "summary", content: "old summary text", ageDays: 95, importance: 0.5, confidence: 0.5, userId: f.userIds[2] });

    const result = await f.service().run({ orgId: f.orgId, now: NOW });
    expect(result).toEqual({ summarized: 0, decayed: 2, archived: 1, forgotten: 0 });

    const row1 = (await f.rowsWhere(`id = ${e1.id}`))[0]!;
    expect(row1["status"]).toBe("active");
    expect(Number(row1["importance"])).toBeCloseTo(0.25, 4);
    expect(Number(row1["confidence"])).toBeCloseTo(0.25, 4);
    expect((row1["updated_at"] as Date).getTime()).toBe(NOW.getTime());

    const row2 = (await f.rowsWhere(`id = ${e2.id}`))[0]!;
    expect(row2["status"]).toBe("archived");
    expect(Number(row2["importance"])).toBeCloseTo(0.075, 4);

    const row3 = (await f.rowsWhere(`id = ${s1.id}`))[0]!;
    expect(row3["status"]).toBe("active");
    expect(Number(row3["importance"])).toBeCloseTo(0.25, 4);

    // No new version rows for decay.
    const versionCounts = await sql<{ memory_id: string; one: string }>`
      select memory_id, count(*)::text as one from memory_versions
      where memory_id in (${e1.id}, ${e2.id}, ${s1.id}) group by memory_id
    `.execute(db());
    expect(versionCounts.rows.map((r) => Number(r.one))).toEqual([1, 1, 1]);

    // Decayed rows emit corrected events with resulting status, metadata only.
    const corrected = await f.outboxPayloads("memory.item.corrected");
    expect(corrected).toHaveLength(3);
    const statuses = corrected.map((p) => p["status"]).sort();
    expect(statuses).toEqual(["active", "active", "archived"]);
    for (const payload of corrected) {
      expect(payload["version_no"]).toBe(1);
      expect(payload["content_hash"]).toBeDefined();
    }
    expect(
      (await sql`select 1 as one from audit_logs where org_id = ${f.orgId} and action = 'memory.item.decayed'`.execute(db())).rows,
    ).toHaveLength(2);
    expect(
      (await sql`select 1 as one from audit_logs where org_id = ${f.orgId} and action = 'memory.item.archived'`.execute(db())).rows,
    ).toHaveLength(1);
  });

  it("honours idle recency via last_accessed_at over updated_at for decay", async () => {
    const f = await fixture();
    const touched = await f.insert({
      memoryType: "episodic",
      content: "old but recently recalled",
      ageDays: 200,
      lastAccessedDaysAgo: 10,
      importance: 0.5,
    });
    const result = await f.service({ catalog: catalogFake({ memory_episodic: { retainDays: 3650, deleteMode: "soft_then_purge" } }) })
      .run({ orgId: f.orgId, now: NOW });
    expect(result.decayed).toBe(0);
    expect((await f.rowsWhere(`id = ${touched.id}`))[0]?.["status"]).toBe("active");
  });

  it("forgoes retention-expired rows (soft_then_purge deletes vectors), archives tombstone_only", async () => {
    const f = await fixture();
    const expiring = await f.insert({ memoryType: "episodic", content: "explicitly expired memory", ageDays: 10, expiresDaysAgo: 1, userId: f.userIds[0] });
    const staleByAge = await f.insert({ memoryType: "episodic", content: "past retain window memory", ageDays: 200, userId: f.userIds[1] });
    const tombstoned = await f.insert({ memoryType: "semantic", content: "keep this meaning forever-ish", ageDays: 10, expiresDaysAgo: 1, userId: f.userIds[2] });

    // Seed a vector projection for the first row's current version.
    const profile = await sql<{ id: string }>`
      with provider as (
        insert into model_providers (public_id, org_id, name, base_url)
        values (${createId()}, ${f.orgId}, 'p', 'http://x') returning id
      )
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions)
      select ${createId()}, ${f.orgId}, provider.id, 'embedding', 'embed-m', 1024
      from provider returning id
    `.execute(db());
    const itemRow = (await f.rowsWhere(`id = ${expiring.id}`))[0]!;
    await sql`
      insert into memory_vectors (memory_id, memory_version_id, profile_id, embedding)
      values (${expiring.id}, ${Number(itemRow["current_version_id"])}, ${Number(profile.rows[0]?.id)}, ${dims(1024)}::vector)
    `.execute(db());

    const result = await f
      .service({
        catalog: catalogFake({
          memory_episodic: { retainDays: 180, deleteMode: "soft_then_purge" },
          memory_semantic: { retainDays: 3650, deleteMode: "tombstone_only" },
        }),
      })
      .run({ orgId: f.orgId, now: NOW });
    expect(result).toEqual({ summarized: 0, decayed: 0, archived: 1, forgotten: 2 });

    expect((await f.rowsWhere(`id = ${expiring.id}`))[0]?.["status"]).toBe("forgotten");
    expect((await f.rowsWhere(`id = ${staleByAge.id}`))[0]?.["status"]).toBe("forgotten");
    const vectors = await sql`select 1 as one from memory_vectors where memory_id = ${expiring.id}`.execute(db());
    expect(vectors.rows).toHaveLength(0);

    const tomb = (await f.rowsWhere(`id = ${tombstoned.id}`))[0]!;
    expect(tomb["status"]).toBe("archived");
    expect(tomb["content"]).toBe("keep this meaning forever-ish");

    const forgottenEvents = await f.outboxPayloads("memory.item.forgotten");
    expect(forgottenEvents).toHaveLength(2);
    for (const payload of forgottenEvents) {
      expect(Object.keys(payload).sort()).toEqual(["memory_id", "memory_type", "scope_type"]);
    }
    expect(
      (await sql`select 1 as one from audit_logs where org_id = ${f.orgId} and action = 'memory.item.forgotten'`.execute(db())).rows,
    ).toHaveLength(2);
    expect(
      (await sql`select 1 as one from audit_logs where org_id = ${f.orgId} and action = 'memory.item.archived'`.execute(db())).rows,
    ).toHaveLength(1);
  });

  it("propagates vector cleanup failure and completes on retry without duplicating work", async () => {
    const f = await fixture();
    const expiring = await f.insert({ memoryType: "episodic", content: "forget me on schedule", ageDays: 5, expiresDaysAgo: 1 });

    const base = new PostgresMemoryRepository(db());
    let failNext = true;
    const wrapped = Object.create(base) as PostgresMemoryRepository;
    wrapped.forget = async (trx, memoryId) => {
      if (failNext) {
        failNext = false;
        throw new Error("vector_projection_delete_failed");
      }
      return base.forget(trx, memoryId);
    };

    await expect(f.service({ repository: wrapped }).run({ orgId: f.orgId, now: NOW })).rejects.toThrow(
      "vector_projection_delete_failed",
    );
    expect((await f.rowsWhere(`id = ${expiring.id}`))[0]?.["status"]).toBe("active");

    const retry = await f.service({ repository: wrapped }).run({ orgId: f.orgId, now: NOW });
    expect(retry.forgotten).toBe(1);
    expect((await f.rowsWhere(`id = ${expiring.id}`))[0]?.["status"]).toBe("forgotten");
    expect(
      (await f.outboxPayloads("memory.item.forgotten")).filter((p) => p["memory_id"] === String(expiring.id)),
    ).toHaveLength(1);
  });

  it("skips retention-expired episodic rows for compaction (they are forgotten first)", async () => {
    const f = await fixture();
    await f.insert({ memoryType: "episodic", content: "expired twin one", ageDays: 45, expiresDaysAgo: 1, userId: f.userIds[0] });
    await f.insert({ memoryType: "episodic", content: "expired twin two", ageDays: 46, expiresDaysAgo: 1, userId: f.userIds[0] });
    const result = await f
      .service({ catalog: catalogFake({ memory_episodic: { retainDays: 180, deleteMode: "soft_then_purge" } }) })
      .run({ orgId: f.orgId, now: NOW });
    expect(result).toEqual({ summarized: 0, decayed: 0, archived: 0, forgotten: 2 });
    expect(await f.rowsWhere("memory_type = 'summary'")).toHaveLength(0);
  });

  it("constants place the job on the maintenance queue", () => {
    expect(MEMORY_COMPACTION_JOB_TYPE).toBe("memory_compaction");
    expect(MEMORY_COMPACTION_QUEUE).toBe("maintenance");
  });

  it("keyset-pages past non-actionable rows so a full window cannot starve higher ids", async () => {
    const f = await fixture();
    // Two low-id fresh semantic rows never leave the active set; the old
    // episodic row above them must still be reached with limit: 2.
    await f.insert({ memoryType: "semantic", content: "keeper one", ageDays: 2 });
    await f.insert({ memoryType: "semantic", content: "keeper two", ageDays: 3 });
    const victim = await f.insert({
      memoryType: "episodic",
      content: "idle decay victim",
      ageDays: 100,
      userId: f.userIds[1],
    });
    const result = await f.service().run({ orgId: f.orgId, now: NOW, limit: 2 });
    expect(result.decayed).toBe(1);
    const row = (await f.rowsWhere(`id = ${victim.id}`))[0]!;
    expect(Number(row["importance"])).toBeCloseTo(0.25, 4);
  });

  it("compacts episodic pairs beyond a non-actionable prefix within a small limit", async () => {
    const f = await fixture();
    await f.insert({ memoryType: "semantic", content: "prefix one", ageDays: 1 });
    await f.insert({ memoryType: "semantic", content: "prefix two", ageDays: 1 });
    const e1 = await f.insert({ memoryType: "episodic", content: "old pair one", ageDays: 40 });
    await f.insert({ memoryType: "episodic", content: "fresh other", ageDays: 2, userId: f.userIds[1] });
    const e2 = await f.insert({ memoryType: "episodic", content: "old pair two", ageDays: 41 });
    const idle = await f.insert({ memoryType: "episodic", content: "lone idle", ageDays: 100, userId: f.userIds[2] });

    const result = await f.service().run({ orgId: f.orgId, now: NOW, limit: 2 });
    expect(result.summarized).toBe(1);
    const merged = await f.rowsWhere(`id in (${e1.id}, ${e2.id})`);
    expect(merged.map((r) => r["status"]).sort()).toEqual(["superseded", "superseded"]);
    expect((await f.rowsWhere(`id = ${idle.id}`))[0]?.["status"]).toBe("active");
    expect(result.decayed).toBe(1);
  });

  it("re-reads catalog retention policy on each run (no stale cache across runs)", async () => {
    const f = await fixture();
    const row = await f.insert({ memoryType: "episodic", content: "window flips later", ageDays: 45 });
    let retainDays = 3650;
    const catalog = {
      async resolveRetention(input: { orgId: number; namespaceId: number; dataClass: DataClass }): Promise<RetentionPolicyValue> {
        return { dataClass: input.dataClass, retainDays, deleteMode: "soft_then_purge" as const, source: "platform" as const };
      },
    } as unknown as CatalogServicePort;
    const service = f.service({ catalog });

    const first = await service.run({ orgId: f.orgId, now: NOW });
    expect(first.forgotten).toBe(0);
    retainDays = 30;
    const second = await service.run({ orgId: f.orgId, now: NOW });
    expect(second.forgotten).toBe(1);
    expect((await f.rowsWhere(`id = ${row.id}`))[0]?.["status"]).toBe("forgotten");
  });

  it("handler validates payload fields and delegates to the service", async () => {
    const calls: MemoryCompactionInput[] = [];
    const runner: MemoryCompactionRunner = {
      async run(input: MemoryCompactionInput): Promise<MemoryCompactionResult> {
        calls.push(input);
        return { summarized: 0, decayed: 0, archived: 0, forgotten: 0 };
      },
    };
    const handler = createMemoryCompactionHandler({ service: runner });
    const job = (payload: unknown): Job => ({ payload } as Job);

    await handler(job(undefined));
    await handler(job(null));
    await handler(job({ orgId: 3, now: "2026-01-02T03:04:05.000Z", limit: 5 }));
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({});
    expect(calls[1]).toEqual({});
    expect(calls[2]?.orgId).toBe(3);
    expect(calls[2]?.limit).toBe(5);
    expect(calls[2]?.now?.toISOString()).toBe("2026-01-02T03:04:05.000Z");

    await expect(handler(job("nope"))).rejects.toThrow();
    await expect(handler(job([1, 2]))).rejects.toThrow();
    await expect(handler(job({ now: {} }))).rejects.toThrow();
    await expect(handler(job({ orgId: 0 }))).rejects.toThrow();
    await expect(handler(job({ orgId: "x" }))).rejects.toThrow();
    await expect(handler(job({ now: "not-a-date" }))).rejects.toThrow();
    await expect(handler(job({ limit: 0 }))).rejects.toThrow();
    await expect(handler(job({ limit: 1.5 }))).rejects.toThrow();
    expect(calls).toHaveLength(3);
  });
});
