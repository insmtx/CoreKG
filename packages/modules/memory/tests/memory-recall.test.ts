import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { expect, it } from "vitest";
import { AppError, createId, withTransaction, type Database, type Db } from "@corekg/framework";
import type { Agent, AgentDirectory } from "@corekg/chat";
import type { PermissionService, SensitivityGate, SensitivityLevel } from "@corekg/permission";
import {
  MemoryRecallService,
  PostgresMemorySearch,
  type MemoryActor,
  type MemoryNamespaceAccess,
  type MemoryScopeType,
  type MemoryVectorRecallPort,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

const QUERY = "dark mode editors";
const MATCH = "The user prefers dark mode in all editors";

interface InsertedItem {
  id: number;
  publicId: string;
}

interface Fixture {
  orgId: number;
  userId: number;
  otherUserId: number;
  nsId: number;
  otherNsId: number;
  agentId: number;
  archivedAgentId: number;
  actor: MemoryActor;
  insert: (o: {
    scopeType: MemoryScopeType;
    userId?: number;
    agentId?: number;
    namespaceId?: number;
    content?: string;
    sensitivity?: string;
    status?: string;
  }) => Promise<InsertedItem>;
  insertAll: (
    items: Array<Parameters<Fixture["insert"]>[0]>,
  ) => Promise<InsertedItem[]>;
  service: (deps: {
    gate: SensitivityGate;
    readableNs?: number[];
    vector?: MemoryVectorRecallPort;
    access?: MemoryNamespaceAccess;
  }) => MemoryRecallService;
}

function fakeGate(opts: { canWrite?: number[]; sysAdmin?: boolean } = {}): SensitivityGate {
  return {
    async requireRead() {
      /* row-level checks are not used by the read service */
    },
    async readScope({ namespaceId, action }) {
      const levels: SensitivityLevel[] = ["public", "internal"];
      if (action === "write" || (opts.canWrite ?? []).includes(namespaceId)) levels.push("confidential");
      if (opts.sysAdmin === true) levels.push("restricted");
      return { levels, restrictedAllowIds: [] };
    },
  };
}

const allow: MemoryNamespaceAccess = { require: async () => true };
const deny: MemoryNamespaceAccess = { require: async () => false };

function fakePermission(readable: number[]): PermissionService {
  return {
    async readableNamespaceIds() {
      return readable;
    },
  } as unknown as PermissionService;
}

function fakeDirectory(agents: Array<{ id: number; status: "active" | "archived" }>): AgentDirectory {
  return {
    async findByPublicId() {
      return undefined;
    },
    async exists(_orgId, agentId) {
      return agents.some((agent) => agent.id === agentId);
    },
    async get(_orgId, agentId) {
      const found = agents.find((agent) => agent.id === agentId);
      return found === undefined ? undefined : ({ id: found.id, status: found.status } as Agent);
    },
  };
}

describeDb("memory recall service", () => {
  const db = useTestDb();

  async function insertItem(
    executor: Db | Transaction<Database>,
    f: Pick<Fixture, "orgId" | "userId">,
    o: {
      scopeType: MemoryScopeType;
      userId?: number;
      agentId?: number;
      namespaceId?: number;
      content?: string;
      sensitivity?: string;
      status?: string;
    },
  ): Promise<InsertedItem> {
    const publicId = createId();
    const rows = await sql<{ id: string }>`
      insert into memory_items (
        public_id, org_id, namespace_id, scope_type, subject_user_id, subject_agent_id,
        memory_type, content, content_hash, sensitivity, status, retention_class, created_by
      ) values (
        ${publicId}, ${f.orgId}, ${o.namespaceId ?? 0}, ${o.scopeType},
        ${o.userId ?? null}, ${o.agentId ?? null}, 'semantic',
        ${o.content ?? MATCH}, ${sha256(publicId)}, ${o.sensitivity ?? "internal"},
        ${o.status ?? "active"}, ${o.scopeType === "namespace" ? "memory_shared" : "memory_semantic"},
        ${f.userId}
      )
      returning id
    `.execute(executor);
    return { id: Number(rows.rows[0]?.id), publicId };
  }

  async function fixture(): Promise<Fixture> {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const users = await sql<{ id: string }>`
      insert into users (public_id, org_id, email)
      values (${createId()}, ${orgId}, ${`${createId()}@a.test`}), (${createId()}, ${orgId}, ${`${createId()}@b.test`})
      returning id
    `.execute(db());
    const userId = Number(users.rows[0]?.id);
    const otherUserId = Number(users.rows[1]?.id);
    const namespaces = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha'), (${createId()}, ${orgId}, 'beta')
      returning id, public_id
    `.execute(db());
    const nsId = Number(namespaces.rows[0]?.id);
    const nsPublicId = namespaces.rows[0]?.public_id ?? "ns";
    const otherNsId = Number(namespaces.rows[1]?.id);
    const agents = await sql<{ id: string }>`
      insert into agents (public_id, org_id, namespace_id, name, status, created_by)
      values
        (${createId()}, ${orgId}, ${nsId}, 'active-agent', 'active', ${userId}),
        (${createId()}, ${orgId}, ${nsId}, 'archived-agent', 'archived', ${userId})
      returning id
    `.execute(db());
    const agentId = Number(agents.rows[0]?.id);
    const archivedAgentId = Number(agents.rows[1]?.id);
    const base = { orgId, userId };

    const insert = (o: Parameters<typeof insertItem>[2]): Promise<InsertedItem> =>
      insertItem(db(), base, o);
    // one transaction per batch: now() is statement-stable, so rows in a batch
    // share created_at/updated_at and equal-content rows end up with equal scores.
    const insertAll = (items: Array<Parameters<typeof insertItem>[2]>): Promise<InsertedItem[]> =>
      withTransaction(db(), async (trx) => {
        const out: InsertedItem[] = [];
        for (const item of items) out.push(await insertItem(trx, base, item));
        return out;
      });

    const search = new PostgresMemorySearch(db());
    const service: Fixture["service"] = ({ gate, vector, access = allow, readableNs = [nsId] }) =>
      new MemoryRecallService({
        db: db(),
        search,
        namespaceAccess: access,
        sensitivity: gate,
        permission: fakePermission(readableNs),
        agentDirectory: fakeDirectory([
          { id: agentId, status: "active" },
          { id: archivedAgentId, status: "archived" },
        ]),
        ...(vector === undefined ? {} : { vector }),
      });

    return {
      orgId,
      userId,
      otherUserId,
      nsId,
      otherNsId,
      agentId,
      archivedAgentId,
      actor: { orgId, namespaceId: nsId, userId, namespacePublicId: nsPublicId },
      insert,
      insertAll,
      service,
    };
  }

  const expect403 = async (promise: Promise<unknown>): Promise<AppError> => {
    let caught: unknown;
    try {
      await promise;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).status).toBe(403);
    return caught as AppError;
  };

  // ------------------------------------------------------------- scope priority

  it("defaults to user + namespace without agent context, user first", async () => {
    const f = await fixture();
    const rows = await f.insertAll([
      { scopeType: "user_agent", userId: f.userId, agentId: f.agentId },
      { scopeType: "user", userId: f.userId },
      { scopeType: "agent", agentId: f.agentId },
      { scopeType: "namespace", namespaceId: f.nsId },
    ]);
    const [, user, , shared] = rows as [InsertedItem, InsertedItem, InsertedItem, InsertedItem];
    const result = await f.service({ gate: fakeGate() }).recall(f.actor, { query: QUERY });
    expect(result.items.map((entry) => entry.item.publicId)).toEqual([user.publicId, shared.publicId]);
  });

  it("priority user_agent > user > agent > namespace with an active agent", async () => {
    const f = await fixture();
    const rows = await f.insertAll([
      { scopeType: "user_agent", userId: f.userId, agentId: f.agentId },
      { scopeType: "user", userId: f.userId },
      { scopeType: "agent", agentId: f.agentId },
      { scopeType: "namespace", namespaceId: f.nsId },
    ]);
    const [ua, user, agent, shared] = rows as [InsertedItem, InsertedItem, InsertedItem, InsertedItem];
    const actor: MemoryActor = { ...f.actor, agentId: f.agentId };
    const result = await f.service({ gate: fakeGate() }).recall(actor, { query: QUERY });
    expect(result.items.map((entry) => entry.item.publicId)).toEqual([
      ua.publicId,
      user.publicId,
      agent.publicId,
      shared.publicId,
    ]);
  });

  it("explicit scopes keep the requested set and order", async () => {
    const f = await fixture();
    const rows = await f.insertAll([
      { scopeType: "user_agent", userId: f.userId, agentId: f.agentId },
      { scopeType: "user", userId: f.userId },
      { scopeType: "namespace", namespaceId: f.nsId },
    ]);
    const [ua, user, shared] = rows as [InsertedItem, InsertedItem, InsertedItem];
    const actor: MemoryActor = { ...f.actor, agentId: f.agentId };
    const result = await f
      .service({ gate: fakeGate() })
      .recall(actor, { query: QUERY, scopes: ["namespace", "user"] });
    expect(result.items.map((entry) => entry.item.publicId)).toEqual([shared.publicId, user.publicId]);
    expect(ua.publicId).not.toContain("unset");
  });

  // ------------------------------------------------------------ agent context

  it("rejects explicit agent scopes without an active agent", async () => {
    const f = await fixture();
    const service = f.service({ gate: fakeGate() });
    await expect403(service.recall(f.actor, { query: QUERY, scopes: ["user_agent"] }));
    await expect403(service.recall(f.actor, { query: QUERY, scopes: ["agent"] }));
    const archived: MemoryActor = { ...f.actor, agentId: f.archivedAgentId };
    await expect403(service.recall(archived, { query: QUERY, scopes: ["agent"] }));
  });

  // --------------------------------------------------------- cross-subject leak

  it("never returns another subject's personal rows", async () => {
    const f = await fixture();
    const mine = await f.insert({ scopeType: "user", userId: f.userId });
    const theirs = await f.insert({ scopeType: "user", userId: f.otherUserId });
    const theirAgent = await f.insert({ scopeType: "user_agent", userId: f.otherUserId, agentId: f.agentId });
    const actor: MemoryActor = { ...f.actor, agentId: f.agentId };
    const result = await f.service({ gate: fakeGate() }).recall(actor, { query: QUERY });
    const ids = result.items.map((entry) => entry.item.publicId);
    expect(ids).toContain(mine.publicId);
    expect(ids).not.toContain(theirs.publicId);
    expect(ids).not.toContain(theirAgent.publicId);
  });

  it("namespace rows are limited to readable namespaces", async () => {
    const f = await fixture();
    const shared = await f.insert({ scopeType: "namespace", namespaceId: f.nsId });
    const hidden = await f.insert({ scopeType: "namespace", namespaceId: f.otherNsId });
    const result = await f
      .service({ gate: fakeGate(), readableNs: [f.nsId] })
      .recall(f.actor, { query: QUERY, scopes: ["namespace"] });
    const ids = result.items.map((entry) => entry.item.publicId);
    expect(ids).toContain(shared.publicId);
    expect(ids).not.toContain(hidden.publicId);
  });

  // ------------------------------------------------------------- sensitivity

  it("confidential hidden without namespace write, visible with it", async () => {
    const f = await fixture();
    const secret = await f.insert({ scopeType: "namespace", namespaceId: f.nsId, sensitivity: "confidential" });
    const plain = await f.service({ gate: fakeGate() });
    const hidden = await plain.recall(f.actor, { query: QUERY, scopes: ["namespace"] });
    expect(hidden.items.map((entry) => entry.item.publicId)).not.toContain(secret.publicId);
    const writer = await f
      .service({ gate: fakeGate({ canWrite: [f.nsId] }) })
      .recall(f.actor, { query: QUERY, scopes: ["namespace"] });
    expect(writer.items.map((entry) => entry.item.publicId)).toContain(secret.publicId);
  });

  it("restricted hidden from non-admin, visible to sys_admin", async () => {
    const f = await fixture();
    const restricted = await f.insert({ scopeType: "user", userId: f.userId, sensitivity: "restricted" });
    const nonAdmin = await f.service({ gate: fakeGate() }).recall(f.actor, { query: QUERY });
    expect(nonAdmin.items.map((entry) => entry.item.publicId)).not.toContain(restricted.publicId);
    const admin = await f
      .service({ gate: fakeGate({ sysAdmin: true }) })
      .recall(f.actor, { query: QUERY });
    expect(admin.items.map((entry) => entry.item.publicId)).toContain(restricted.publicId);
  });

  // ---------------------------------------------------- statuses and versions

  it("excludes forgotten, superseded and archived rows and old version content", async () => {
    const f = await fixture();
    const active = await f.insert({ scopeType: "user", userId: f.userId });
    const forgotten = await f.insert({ scopeType: "user", userId: f.userId, status: "forgotten" });
    const superseded = await f.insert({ scopeType: "user", userId: f.userId, status: "superseded" });
    const archived = await f.insert({ scopeType: "user", userId: f.userId, status: "archived" });
    // old version content lives only in memory_versions; the current view moved on
    const moved = await f.insert({ scopeType: "user", userId: f.userId, content: "The user switched to light mode everywhere now" });
    await sql`
      insert into memory_versions (public_id, memory_id, version_no, content, content_hash, status, created_by)
      values (${createId()}, ${moved.id}, 1, ${MATCH}, ${sha256("old")}, 'superseded', ${f.userId})
    `.execute(db());
    const service = f.service({ gate: fakeGate() });
    const ids = (await service.recall(f.actor, { query: QUERY })).items.map((entry) => entry.item.publicId);
    expect(ids).toContain(active.publicId);
    expect(ids).not.toContain(forgotten.publicId);
    expect(ids).not.toContain(superseded.publicId);
    expect(ids).not.toContain(archived.publicId);
    expect(ids).not.toContain(moved.publicId);
    for (const entry of (await service.recall(f.actor, { query: "light mode" })).items) {
      expect(entry.item.content).not.toBe(MATCH);
    }
  });

  it("bumps access stats without touching updated_at or emitting events", async () => {
    const f = await fixture();
    const stale = new Date(Date.UTC(2026, 0, 5, 12, 0, 0));
    const publicId = createId();
    const rows = await sql<{ id: string; updated_at: Date }>`
      insert into memory_items (
        public_id, org_id, namespace_id, scope_type, subject_user_id, memory_type, content,
        content_hash, sensitivity, status, retention_class, created_by, updated_at, access_count
      ) values (
        ${publicId}, ${f.orgId}, 0, 'user', ${f.userId}, 'semantic', ${MATCH},
        ${sha256(publicId)}, 'internal', 'active', 'memory_semantic', ${f.userId}, ${stale}, 0
      )
      returning id, updated_at
    `.execute(db());
    const itemId = Number(rows.rows[0]?.id);
    const before = rows.rows[0]?.updated_at.toISOString();
    const eventsBefore = await sql<{ n: string }>`
      select count(*)::text as n from outbox_events
    `.execute(db());
    const result = await f.service({ gate: fakeGate() }).recall(f.actor, { query: QUERY });
    expect(result.items.map((entry) => entry.item.publicId)).toContain(publicId);
    const after = await sql<{ last_accessed_at: Date | null; access_count: number; updated_at: Date }>`
      select last_accessed_at, access_count, updated_at from memory_items where id = ${itemId}
    `.execute(db());
    expect(after.rows[0]?.last_accessed_at).not.toBeNull();
    expect(after.rows[0]?.access_count).toBe(1);
    expect(after.rows[0]?.updated_at.toISOString()).toBe(before);
    const eventsAfter = await sql<{ n: string }>`select count(*)::text as n from outbox_events`.execute(db());
    expect(eventsAfter.rows[0]?.n).toBe(eventsBefore.rows[0]?.n);
  });

  // ------------------------------------------------------------------- vector

  it("returns lexical results with degraded vector_unavailable and no vector port", async () => {
    const f = await fixture();
    const mine = await f.insert({ scopeType: "user", userId: f.userId });
    const result = await f.service({ gate: fakeGate() }).recall(f.actor, { query: QUERY });
    expect(result.vectorUsed).toBe(false);
    expect(result.degraded).toEqual(["vector_unavailable"]);
    expect(result.items.map((entry) => entry.item.publicId)).toEqual([mine.publicId]);
  });

  it("vector candidates rejoin through scope, status and sensitivity checks", async () => {
    const f = await fixture();
    const mine = await f.insert({ scopeType: "namespace", namespaceId: f.nsId });
    const forgotten = await f.insert({ scopeType: "namespace", namespaceId: f.nsId, status: "forgotten" });
    const otherNs = await f.insert({ scopeType: "namespace", namespaceId: f.otherNsId });
    const vector: MemoryVectorRecallPort = {
      async candidates() {
        return [
          { memoryId: mine.id, similarity: 0.9 },
          { memoryId: forgotten.id, similarity: 0.95 },
          { memoryId: otherNs.id, similarity: 0.97 },
        ];
      },
    };
    const result = await f
      .service({ gate: fakeGate(), vector, readableNs: [f.nsId] })
      .recall(f.actor, { query: QUERY, scopes: ["namespace"] });
    expect(result.vectorUsed).toBe(true);
    expect(result.degraded).toEqual([]);
    const ids = result.items.map((entry) => entry.item.publicId);
    expect(ids).toEqual([mine.publicId]);
  });

  it("a vector port reporting unavailability degrades but keeps lexical results", async () => {
    const f = await fixture();
    const mine = await f.insert({ scopeType: "user", userId: f.userId });
    const vector: MemoryVectorRecallPort = {
      async candidates() {
        return null;
      },
    };
    const result = await f.service({ gate: fakeGate(), vector }).recall(f.actor, { query: QUERY });
    expect(result.vectorUsed).toBe(false);
    expect(result.degraded).toEqual(["vector_unavailable"]);
    expect(result.items.map((entry) => entry.item.publicId)).toEqual([mine.publicId]);
  });

  it("topK bounds the merged result set", async () => {
    const f = await fixture();
    await f.insertAll([
      { scopeType: "user", userId: f.userId },
      { scopeType: "user", userId: f.userId, content: "Dark mode for editors and terminals only" },
      { scopeType: "user", userId: f.userId, content: "Editors run in dark mode at night" },
    ]);
    const result = await f.service({ gate: fakeGate() }).recall(f.actor, { query: QUERY, topK: 1 });
    expect(result.items).toHaveLength(1);
  });

  // ------------------------------------------------------------- list / export

  it("list narrows by scope type and memory type with pagination", async () => {
    const f = await fixture();
    const userSemantic = await f.insert({ scopeType: "user", userId: f.userId });
    const shared = await f.insert({ scopeType: "namespace", namespaceId: f.nsId });
    const service = f.service({ gate: fakeGate() });
    const namespaceOnly = await service.list(f.actor, { scopeType: "namespace", limit: 50, offset: 0 });
    expect(namespaceOnly.map((item) => item.publicId)).toEqual([shared.publicId]);
    const page = await service.list(f.actor, { limit: 1, offset: 0 });
    expect(page).toHaveLength(1);
    const episodic = await service.list(f.actor, { memoryType: "episodic", limit: 50, offset: 0 });
    expect(episodic).toHaveLength(0);
    expect(userSemantic).toBeTruthy();
  });

  it("export returns readable items with metadata-only audit", async () => {
    const f = await fixture();
    const mine = await f.insert({ scopeType: "user", userId: f.userId });
    const theirs = await f.insert({ scopeType: "user", userId: f.otherUserId });
    const result = await f.service({ gate: fakeGate() }).export(f.actor, {});
    expect(result.exportedAt).toMatch(/Z$/);
    const ids = result.items.map((item) => item.publicId);
    expect(ids).toContain(mine.publicId);
    expect(ids).not.toContain(theirs.publicId);
    const audits = await sql<{ after: string }>`
      select "after"::text as after from audit_logs
      where org_id = ${f.orgId} and action = 'memory.exported'
    `.execute(db());
    expect(audits.rows).toHaveLength(1);
    const after = audits.rows[0]?.after ?? "";
    expect(after).not.toContain(MATCH);
    expect(after).toContain("count");
    const service = f.service({ gate: fakeGate() });
    const scoped = await service.export(f.actor, { scopeType: "namespace" });
    expect(scoped.items.every((item) => item.scopeType === "namespace")).toBe(true);
  });

  // --------------------------------------------------------- namespace guard

  it("denies recall and list before any memory search when namespace access fails", async () => {
    const f = await fixture();
    await f.insert({ scopeType: "user", userId: f.userId });
    const service = f.service({ gate: fakeGate(), access: deny });
    await expect403(service.recall(f.actor, { query: QUERY }));
    await expect403(service.list(f.actor, { limit: 10, offset: 0 }));
    await expect403(service.export(f.actor, {}));
  });
});
