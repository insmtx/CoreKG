import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agentResponseSchema } from "@corekg/contracts";
import {
  createDb,
  createId,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type ModuleContext,
} from "@corekg/framework";
import { createChatModule, type AgentDirectory } from "../src/index.js";
import type { ChatPrincipal } from "../src/interfaces/chat.routes.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";
import { contextWith } from "./support/chat-fixture.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `chat_agent_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("agent resource", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let directory: AgentDirectory;
  let principal: ChatPrincipal;
  let orgId: number;
  let creatorId: number;
  let memberId: number;
  let adminId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]?.id);
    const users = await sql<{ id: string }>`
      insert into users (public_id, email)
      values (${createId()}, 'creator@example.test'), (${createId()}, 'member@example.test'),
             (${createId()}, 'admin@example.test')
      returning id
    `.execute(db);
    creatorId = Number(users.rows[0]?.id);
    memberId = Number(users.rows[1]?.id);
    adminId = Number(users.rows[2]?.id);

    app = createServer({
      service: "chat-agent-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    createChatModule({
      gateway: new FakeChatModel(),
      context: contextWith(),
      excel: fakeExcel,
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => principal,
      },
      spaces: {
        resolve: async () => [],
        publicIds: async () => new Map(),
      },
      authorizer: { require: async () => undefined },
      onAgentDirectory: (dir) => {
        directory = dir;
      },
    }).register?.(app, {
      config: { service: "chat-agent-test" },
      logger: app.log,
      db,
    } as unknown as ModuleContext);
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    if (db !== undefined) await destroyDb(db);
    if (!url) return;
    const admin = createDb(url);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  const asUser = (userId: number, sysRole?: string) => {
    principal = { kind: "user", userId, orgId, ...(sysRole === undefined ? {} : { sysRole }) };
  };

  beforeEach(() => {
    asUser(creatorId);
  });

  async function json(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await app.inject({
      method,
      url: path,
      ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
    });
    let parsed: Record<string, unknown> = {};
    try {
      parsed = response.json() as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    if (response.statusCode >= 500) {
      console.error(method, path, "->", response.body);
    }
    return { status: response.statusCode, body: parsed };
  }

  async function createAgent(name: string, extra: Record<string, unknown> = {}) {
    const res = await json("POST", "/v3/agents", { name, ...extra });
    expect(res.status).toBe(201);
    return res.body;
  }

  const internalId = async (publicId: string): Promise<number> => {
    const rows = await sql<{ id: string }>`
      select id from agents where public_id = ${publicId}
    `.execute(db);
    return Number(rows.rows[0]?.id);
  };

  it("creates an agent and returns only the public DTO", async () => {
    const body = await createAgent("Research Bot", {
      description: "reads docs",
      config: { model: "gpt-x", temperature: 0.2 },
    });
    expect(agentResponseSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      name: "Research Bot",
      description: "reads docs",
      status: "active",
    });
    expect(body.config).toEqual({ model: "gpt-x", temperature: 0.2 });
    expect(String(body.id)).toHaveLength(12);
    expect(Object.keys(body).sort()).toEqual([
      "config",
      "created_at",
      "description",
      "id",
      "name",
      "status",
      "updated_at",
    ]);
  });

  it("rejects invalid create payloads", async () => {
    expect((await json("POST", "/v3/agents", { name: "" })).status).toBe(400);
    expect((await json("POST", "/v3/agents", {})).status).toBe(400);
    expect((await json("POST", "/v3/agents", { name: "x", extra: 1 })).status).toBe(400);
  });

  it("lists active agents for org members plus own archived ones", async () => {
    const mine = await createAgent(`mine-${createId()}`);
    asUser(memberId);
    const other = await createAgent(`other-${createId()}`);
    asUser(creatorId);
    const archived = await json("POST", `/v3/agents/${String(mine.id)}/archive`);
    expect(archived.status).toBe(204);

    asUser(memberId);
    const listed = await json("GET", "/v3/agents");
    expect(listed.status).toBe(200);
    const ids = (listed.body.items as Array<Record<string, unknown>>).map((i) => String(i.id));
    expect(ids).toContain(String(other.id));
    // creator's archived agent is not listed for other members
    expect(ids).not.toContain(String(mine.id));

    asUser(creatorId);
    const ownList = await json("GET", "/v3/agents");
    const ownIds = (ownList.body.items as Array<Record<string, unknown>>).map((i) => String(i.id));
    expect(ownIds).toContain(String(mine.id));
    for (const item of ownList.body.items as Array<Record<string, unknown>>) {
      expect(agentResponseSchema.safeParse(item).success).toBe(true);
    }
  });

  it("gates patch on creator or sys_admin", async () => {
    const body = await createAgent(`patch-${createId()}`, { description: "before" });

    asUser(memberId);
    expect((await json("PATCH", `/v3/agents/${String(body.id)}`, { description: "hijack" })).status).toBe(403);
    expect((await json("POST", `/v3/agents/${String(body.id)}/archive`)).status).toBe(403);

    asUser(adminId, "sys_admin");
    const adminPatch = await json("PATCH", `/v3/agents/${String(body.id)}`, { name: "Renamed By Admin" });
    expect(adminPatch.status).toBe(200);
    expect(adminPatch.body.name).toBe("Renamed By Admin");

    asUser(creatorId);
    const creatorPatch = await json("PATCH", `/v3/agents/${String(body.id)}`, { description: "after" });
    expect(creatorPatch.status).toBe(200);
    expect(creatorPatch.body.description).toBe("after");
    expect((await json("PATCH", "/v3/agents/missing-public-id", { name: "x" })).status).toBe(404);
    expect((await json("PATCH", `/v3/agents/${String(body.id)}`, {})).status).toBe(400);
  });

  it("conflicts on duplicate active names", async () => {
    const first = await createAgent("dup-name");
    expect((await json("POST", "/v3/agents", { name: "dup-name" })).status).toBe(409);
    const second = await createAgent("dup-name-2");
    expect(
      (await json("PATCH", `/v3/agents/${String(second.id)}`, { name: "dup-name" })).status,
    ).toBe(409);
    expect(first.status).toBe("active");
  });

  it("archives: directory keeps identity but hides from active lookup", async () => {
    const body = await createAgent(`archive-${createId()}`);
    const publicId = String(body.id);
    const id = await internalId(publicId);

    const before = await directory.findByPublicId(orgId, publicId);
    expect(before?.publicId).toBe(publicId);
    expect(before?.status).toBe("active");
    expect(await directory.get(orgId, id)).toBeDefined();

    expect((await json("POST", `/v3/agents/${publicId}/archive`)).status).toBe(204);
    expect((await json("POST", `/v3/agents/${publicId}/archive`)).status).toBe(204);
    expect(await directory.findByPublicId(orgId, publicId)).toBeUndefined();
    expect(await directory.exists(orgId, id)).toBe(true);
    const row = await directory.get(orgId, id);
    expect(row?.status).toBe("archived");
    expect(await directory.findByPublicId(999_999, publicId)).toBeUndefined();

    // archived frees the active name
    const recreated = await json("POST", "/v3/agents", { name: String(body.name) });
    expect(recreated.status).toBe(201);
    // archived agents cannot be patched
    expect(
      (await json("PATCH", `/v3/agents/${publicId}`, { description: "late" })).status,
    ).toBe(404);
  });

  it("writes audit rows and outbox events with internal ids only", async () => {
    const body = await createAgent(`audit-${createId()}`);
    const publicId = String(body.id);
    const id = await internalId(publicId);
    await json("PATCH", `/v3/agents/${publicId}`, { description: "audited" });
    await json("POST", `/v3/agents/${publicId}/archive`);

    const audits = await sql<{ action: string }>`
      select action from audit_logs
      where action in ('agent.created', 'agent.updated', 'agent.archived')
        and resource_id = ${id}
      order by id asc
    `.execute(db);
    expect(audits.rows.map((r) => r.action)).toEqual([
      "agent.created",
      "agent.updated",
      "agent.archived",
    ]);

    const events = await sql<{ event_type: string; payload: Record<string, unknown> }>`
      select event_type, payload from outbox_events
      where event_type in ('agent.created', 'agent.updated', 'agent.archived')
        and aggregate_id = ${String(id)}
      order by id asc
    `.execute(db);
    expect(events.rows.map((r) => r.event_type)).toEqual([
      "agent.created",
      "agent.updated",
      "agent.archived",
    ]);
    for (const row of events.rows) {
      expect(row.payload.agent_id).toBe(String(id));
      const text = JSON.stringify(row.payload);
      expect(text).not.toContain(publicId);
    }
    expect(events.rows[0]?.payload.name).toBe(body.name);
  });
});
