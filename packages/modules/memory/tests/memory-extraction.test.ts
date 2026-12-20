import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId, type Job } from "@corekg/framework";
import type { Agent, AgentDirectory } from "@corekg/chat";
import {
  ConversationEpisodeExtractor,
  MEMORY_EXTRACT_JOB_TYPE,
  MEMORY_QUEUE,
  MemoryExtractionService,
  MemoryWriteService,
  PostgresMemoryRepository,
  createMemoryEnqueuer,
  createMemoryExtractHandler,
  type MemoryNamespaceAccess,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

const SESSION_ID = 77;

describeDb("memory extraction", () => {
  const db = useTestDb();

  function directoryFor(agents: Array<{ id: number; status: "active" | "archived" }>): AgentDirectory {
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

  async function fixture() {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'ExtractAcme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const user = await sql<{ id: string }>`
      insert into users (public_id, org_id, email)
      values (${createId()}, ${orgId}, ${`${createId()}@e.test`}) returning id
    `.execute(db());
    const userId = Number(user.rows[0]?.id);
    const ns = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'extract-ns') returning id, public_id
    `.execute(db());
    const namespaceId = Number(ns.rows[0]?.id);
    const agents = await sql<{ id: string }>`
      insert into agents (public_id, org_id, namespace_id, name, status, created_by)
      values
        (${createId()}, ${orgId}, ${namespaceId}, 'live-agent', 'active', ${userId}),
        (${createId()}, ${orgId}, ${namespaceId}, 'old-agent', 'archived', ${userId})
      returning id
    `.execute(db());
    const agentId = Number(agents.rows[0]?.id);
    const archivedAgentId = Number(agents.rows[1]?.id);

    const directory = directoryFor([
      { id: agentId, status: "active" },
      { id: archivedAgentId, status: "archived" },
    ]);
    const writeService = (access: MemoryNamespaceAccess = { require: async () => true }) =>
      new MemoryWriteService({
        db: db(),
        repository: new PostgresMemoryRepository(db()),
        namespaceAccess: access,
        agentDirectory: directory,
      });
    const service = (overrides: Partial<ConstructorParameters<typeof MemoryExtractionService>[0]> = {}) =>
      new MemoryExtractionService({
        writeService: writeService(),
        agentDirectory: directory,
        ...overrides,
      });
    // Random turn text: same-scope pg_trgm conflict would supersede near-duplicate
    // content, and these tests need to observe distinct items.
    let seq = 0;
    const payload = (overrides: Record<string, unknown> = {}) => ({
      orgId,
      namespaceId,
      userId,
      sessionId: SESSION_ID,
      question: `${createId()} 用户喜欢什么颜色`,
      answer: `蓝色 ${createId()}`,
      userMessageId: 1000 + (seq += 1),
      assistantMessageId: 9000 + seq,
      ...overrides,
    });
    const items = async (where: string) =>
      (await sql`select * from memory_items where org_id = ${orgId} and ${sql.raw(where)}`.execute(db())).rows;
    return { orgId, userId, namespaceId, agentId, archivedAgentId, writeService, service, payload, items };
  }

  it("enqueuer creates exactly one job per assistantMessageId", async () => {
    const f = await fixture();
    const enqueuer = createMemoryEnqueuer(db());
    const event = f.payload({ sessionId: undefined });
    const key = String(event.assistantMessageId);
    const first = await enqueuer.submit(event);
    const second = await enqueuer.submit(event);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);

    const rows = (
      await sql`
        select * from jobs where queue = ${MEMORY_QUEUE}
          and payload->>'assistantMessageId' = ${key}
      `.execute(db())
    ).rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    const job = rows[0]!;
    expect(job["job_type"]).toBe(MEMORY_EXTRACT_JOB_TYPE);
    expect(job["idempotency_key"]).toBe(`memory:extract:${key}`);
    expect(job["max_attempts"]).toBe(3);
    expect(Number(job["org_id"])).toBe(f.orgId);
    expect(Number(job["namespace_id"])).toBe(f.namespaceId);
  });

  it("enqueuer rejects a non-positive assistantMessageId", async () => {
    const f = await fixture();
    const enqueuer = createMemoryEnqueuer(db());
    await expect(
      enqueuer.submit(f.payload({ assistantMessageId: 0 })),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      enqueuer.submit(f.payload({ assistantMessageId: 1.5 })),
    ).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("extracts one episodic memory with provenance and defaults", async () => {
    const f = await fixture();
    const p = f.payload();
    const result = await f.service().extractConversation(p);
    expect(result).toMatchObject({ written: 1, deduplicated: 0, skipped: 0 });

    const rows = await f.items("scope_type = 'user' and memory_type = 'episodic'");
    expect(rows).toHaveLength(1);
    const row = rows[0] as Record<string, unknown>;
    expect(row["content"]).toBe(`Q: ${p.question}\nA: ${p.answer}`);
    expect(row["confidence"]).toBeCloseTo(0.6);
    expect(row["importance"]).toBeCloseTo(0.4);
    expect(row["sensitivity"]).toBe("internal");
    expect(Number(row["subject_user_id"])).toBe(f.userId);
    const provenance = row["provenance"] as Record<string, unknown>;
    expect(provenance["message_ids"]).toEqual([p.userMessageId, p.assistantMessageId]);
    expect(provenance["session_id"]).toBe(SESSION_ID);
  });

  it("omits session_id when the payload has no session", async () => {
    const f = await fixture();
    await f.service().extractConversation(f.payload({ sessionId: undefined }));
    const rows = await f.items("memory_type = 'episodic'");
    const provenance = (rows[0] as Record<string, unknown>)["provenance"] as Record<string, unknown>;
    expect(provenance["session_id"]).toBeUndefined();
  });

  it("rerunning the same payload does not duplicate active memories or versions", async () => {
    const f = await fixture();
    const service = f.service();
    const p = f.payload();
    await service.extractConversation(p);
    const again = await service.extractConversation(p);
    expect(again).toMatchObject({ written: 0, deduplicated: 1 });

    const rows = await f.items("memory_type = 'episodic'");
    expect(rows).toHaveLength(1);
    const versions = await sql<{ n: string }>`
      select count(*)::text as n from memory_versions
      where memory_id = ${Number((rows[0] as Record<string, unknown>)["id"])}
    `.execute(db());
    expect(Number(versions.rows[0]?.n)).toBe(1);
  });

  it("truncates episode content to 2000 chars", async () => {
    const f = await fixture();
    await f.service().extractConversation(
      f.payload({ question: "x".repeat(2500), answer: "y".repeat(2500) }),
    );
    const rows = await f.items("memory_type = 'episodic'");
    const content = (rows[0] as Record<string, unknown>)["content"] as string;
    expect(content.length).toBeLessThanOrEqual(2000);
    expect(content.startsWith("Q: xxx")).toBe(true);
  });

  it("writes user_agent scope for an active agentId", async () => {
    const f = await fixture();
    await f.service().extractConversation(f.payload({ agentId: f.agentId }));
    const rows = await f.items("scope_type = 'user_agent'");
    expect(rows).toHaveLength(1);
    expect(Number((rows[0] as Record<string, unknown>)["subject_agent_id"])).toBe(f.agentId);
  });

  it("falls back to user scope for archived or unknown agents", async () => {
    const f = await fixture();
    const service = f.service();
    await service.extractConversation(f.payload({ agentId: f.archivedAgentId }));
    await service.extractConversation(f.payload({ agentId: 987654321 }));
    const rows = await f.items("scope_type = 'user'");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect((row as Record<string, unknown>)["subject_agent_id"]).toBeNull();
    }
  });

  it("propagates extractor failures so the job retries", async () => {
    const f = await fixture();
    const service = f.service({
      extractor: {
        async extract() {
          throw new Error("extractor_down");
        },
      },
    });
    await expect(service.extractConversation(f.payload())).rejects.toThrow("extractor_down");
  });

  it("propagates write failures so the job retries", async () => {
    const f = await fixture();
    const service = new MemoryExtractionService({
      writeService: f.writeService({ require: async () => false }),
      agentDirectory: directoryFor([]),
    });
    await expect(service.extractConversation(f.payload())).rejects.toMatchObject({
      code: "permission_denied",
    });
  });

  it("rejects malformed payloads", async () => {
    const f = await fixture();
    const service = f.service();
    await expect(service.extractConversation(f.payload({ orgId: 0 }))).rejects.toMatchObject({
      code: "invalid_argument",
    });
    await expect(
      service.extractConversation(f.payload({ namespaceId: -1 })),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      service.extractConversation(f.payload({ question: 42 as unknown as string })),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      service.extractConversation(f.payload({ assistantMessageId: undefined })),
    ).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("job handler validates the payload and delegates to the service", async () => {
    const f = await fixture();
    const handler = createMemoryExtractHandler({ service: f.service() });
    await handler({ payload: f.payload() } as Job);
    const rows = await f.items("memory_type = 'episodic'");
    expect(rows).toHaveLength(1);

    await expect(handler({ payload: {} } as Job)).rejects.toMatchObject({
      code: "invalid_argument",
    });
    await expect(handler({ payload: null } as Job)).rejects.toMatchObject({
      code: "invalid_argument",
    });
  });

  it("ConversationEpisodeExtractor keeps provenance message ids", async () => {
    const extractor = new ConversationEpisodeExtractor();
    const [memory] = await extractor.extract({
      orgId: 1,
      namespaceId: 2,
      userId: 3,
      question: "q",
      answer: "a",
      userMessageId: 11,
      assistantMessageId: 12,
    });
    expect(memory).toMatchObject({ memoryType: "episodic", content: "Q: q\nA: a" });
    expect(memory?.provenance).toEqual({ message_ids: [11, 12] });
  });
});
