import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  memoryExportResponseSchema,
  memoryItemResponseSchema,
  memoryRecallResponseSchema,
} from "@corekg/contracts";
import {
  AppError,
  createDb,
  createId,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type ModuleContext,
} from "@corekg/framework";
import type { Agent, AgentDirectory } from "@corekg/chat";
import type { AuthorizerPrincipal, PermissionService, SensitivityGate, SensitivityLevel } from "@corekg/permission";
import { createMemoryModule } from "../src/index.js";
import { MemoryWriteService, PostgresMemoryRepository } from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `memory_routes_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const MATCH = "The user prefers dark mode in all editors";

describe.skipIf(!url)("memory routes", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let orgId: number;
  let ownerId: number;
  let outsiderId: number;
  let nsId: number;
  let nsPublicId: string;
  let agentId: number;
  let agentPublicId: string;
  let principal: AuthorizerPrincipal;
  let readable: Set<number>;
  let writable: Set<number>;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    app = createServer({
      service: "memory-routes-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    createMemoryModule({
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => principal,
      },
      spaces: {
        async resolve(org, publicIds) {
          return publicIds[0] === nsPublicId && org === orgId ? [nsId] : [];
        },
      },
      authorizer: {
        async require({ principal: who, action, resourceId }) {
          const allowed =
            who.sysRole === "sys_admin" ||
            (action === "write" ? writable : readable).has(Number(who.userId));
          if (!allowed || Number(resourceId) !== nsId) {
            throw new AppError("permission_denied", 403, "space_denied");
          }
        },
      },
      sensitivity: {
        async requireRead() {
          /* row-level gate is not used by these routes */
        },
        async readScope({ action, principal: who }) {
          const levels: SensitivityLevel[] = ["public", "internal"];
          if (action === "write" || (who.sysRole !== "sys_admin" && writable.has(Number(who.userId)))) {
            levels.push("confidential");
          }
          if (who.sysRole === "sys_admin") levels.push("restricted");
          return { levels, restrictedAllowIds: [] };
        },
      } as SensitivityGate,
      permission: {
        async readableNamespaceIds() {
          return [nsId];
        },
      } as unknown as PermissionService,
      agentDirectory: {
        async findByPublicId(_org, publicId) {
          return publicId === agentPublicId ? ({ id: agentId, status: "active" } as Agent) : undefined;
        },
        async exists(_org, id) {
          return id === agentId;
        },
        async get(_org, id) {
          return id === agentId || id === -1 ? ({ id, status: "active" } as Agent) : undefined;
        },
      } as AgentDirectory,
    }).register?.(app, {
      config: { service: "memory-routes-test" },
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

  beforeEach(async () => {
    readable = new Set();
    writable = new Set();
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Route Co') returning id
    `.execute(db);
    orgId = Number(org.rows[0]?.id);
    const users = await sql<{ id: string }>`
      insert into users (public_id, org_id, email)
      values (${createId()}, ${orgId}, ${`${createId()}@owner.test`}),
             (${createId()}, ${orgId}, ${`${createId()}@out.test`})
      returning id
    `.execute(db);
    ownerId = Number(users.rows[0]?.id);
    outsiderId = Number(users.rows[1]?.id);
    const ns = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name) values (${createId()}, ${orgId}, 'alpha')
      returning id, public_id
    `.execute(db);
    nsId = Number(ns.rows[0]?.id);
    nsPublicId = ns.rows[0]?.public_id ?? "ns";
    const agent = await sql<{ id: string; public_id: string }>`
      insert into agents (public_id, org_id, namespace_id, name, status, created_by)
      values (${createId()}, ${orgId}, ${nsId}, 'agent-x', 'active', ${ownerId})
      returning id, public_id
    `.execute(db);
    agentId = Number(agent.rows[0]?.id);
    agentPublicId = agent.rows[0]?.public_id ?? "agt";
    readable.add(ownerId);
    writable.add(ownerId);
    principal = { kind: "user", userId: ownerId, orgId };
  });

  const asOutsider = () => {
    principal = { kind: "user", userId: outsiderId, orgId };
  };

  async function call(
    method: "GET" | "POST" | "PATCH" | "DELETE",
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
    return { status: response.statusCode, body: parsed };
  }

  /** Seeds a user-scoped row through the write service, like POST /items would. */
  async function seedMemory(content: string): Promise<string> {
    const service = new MemoryWriteService({
      db,
      repository: new PostgresMemoryRepository(db),
      namespaceAccess: { require: async () => true },
    });
    const result = await service.write(
      { orgId, namespaceId: nsId, userId: ownerId, namespacePublicId: nsPublicId },
      { scope: { scopeType: "user" }, memoryType: "semantic", content },
    );
    if (!("item" in result)) throw new Error("seed write skipped");
    return result.item.publicId;
  }

  const base = { scope_type: "user", memory_type: "semantic" };
  const path = (suffix: string): string => `/v3/namespaces/${nsPublicId}/memory${suffix}`;

  it("creates an item and answers a strict public DTO", async () => {
    const created = await call("POST", path("/items"), { ...base, content: MATCH });
    expect(created.status).toBe(201);
    expect(memoryItemResponseSchema.safeParse(created.body).success).toBe(true);
    expect(Object.keys(created.body).sort()).toEqual([
      "confidence",
      "content",
      "created_at",
      "expires_at",
      "id",
      "importance",
      "memory_type",
      "provenance",
      "scope_type",
      "sensitivity",
      "status",
      "structured",
      "updated_at",
    ]);
    expect(typeof created.body.id).toBe("string");
    expect(created.body.content).toBe(MATCH);
  });

  it("skips low-confidence writes with a 200 skipped marker", async () => {
    const response = await call("POST", path("/items"), { ...base, content: MATCH, confidence: 0.1 });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ skipped: "low_confidence" });
    const rows = await sql`select 1 from memory_items where org_id = ${orgId}`.execute(db);
    expect(rows.rows).toHaveLength(0);
  });

  it("rejects invalid bodies and queries with 400 invalid_argument", async () => {
    expect((await call("POST", path("/items"), { ...base, content: "" })).body.code).toBe("invalid_argument");
    expect((await call("POST", path("/items"), { ...base, content: "x", bogus: 1 })).body.code).toBe("invalid_argument");
    expect((await call("GET", path("/items?scope_type=bogus"))).body.code).toBe("invalid_argument");
    expect((await call("GET", path("/items?limit=0"))).body.code).toBe("invalid_argument");
    expect((await call("GET", path("/items?limit=201"))).body.code).toBe("invalid_argument");
    expect((await call("GET", path("/items?offset=-1"))).body.code).toBe("invalid_argument");
    expect((await call("POST", path("/recall"), { query: "" })).body.code).toBe("invalid_argument");
    expect((await call("POST", path("/recall"), { query: "x", top_k: 101 })).body.code).toBe("invalid_argument");
  });

  it("lists, recalls, corrects, exports and forgets through the API", async () => {
    const created = await call("POST", path("/items"), { ...base, content: MATCH });
    const publicId = String(created.body.id);

    const listed = await call("GET", path("/items"));
    expect(listed.status).toBe(200);
    expect(Array.isArray(listed.body)).toBe(true);
    expect((listed.body as unknown as unknown[]).map((row) => (row as Record<string, unknown>).id)).toContain(publicId);

    const recalled = await call("POST", path("/recall"), { query: "dark mode editors" });
    expect(recalled.status).toBe(200);
    expect(memoryRecallResponseSchema.safeParse(recalled.body).success).toBe(true);
    expect(recalled.body.vector_used).toBe(false);
    expect(recalled.body.degraded).toEqual(["vector_unavailable"]);
    const entries = recalled.body.items as Array<{ item: Record<string, unknown>; score: number }>;
    expect(entries.map((entry) => entry.item.id)).toContain(publicId);

    const corrected = await call("PATCH", path(`/items/${publicId}`), { content: "The user prefers light mode in all editors" });
    expect(corrected.status).toBe(200);
    expect(corrected.body.content).toBe("The user prefers light mode in all editors");

    const exported = await call("GET", path("/export"));
    expect(exported.status).toBe(200);
    expect(memoryExportResponseSchema.safeParse(exported.body).success).toBe(true);

    const deleted = await call("DELETE", path(`/items/${publicId}`));
    expect(deleted.status).toBe(204);
    const row = await sql<{ status: string }>`
      select status from memory_items where org_id = ${orgId} and public_id = ${publicId}
    `.execute(db);
    expect(row.rows[0]?.status).toBe("forgotten");
    expect((await call("DELETE", path(`/items/${publicId}`))).status).toBe(404);
  });

  it("writes export audit metadata without content", async () => {
    const unique = `zebra-quantum-${createId()}`;
    await call("POST", path("/items"), { ...base, content: unique });
    const exported = await call("GET", path("/export"));
    expect(exported.status).toBe(200);
    const audits = await sql<{ after: string }>`
      select "after"::text as after from audit_logs
      where org_id = ${orgId} and action = 'memory.exported'
    `.execute(db);
    expect(audits.rows.length).toBeGreaterThan(0);
    const serialized = audits.rows.map((row) => row.after).join("");
    expect(serialized).not.toContain(unique);
    expect(serialized).toContain("count");
  });

  it("blocks the whole request when the namespace ACL fails, before personal data", async () => {
    // a personal row for the owner exists (namespace_id=0): an ACL failure must
    // not touch it, so its access stats stay pristine.
    const publicId = await seedMemory(MATCH);
    const before = await sql<{ access_count: number; updated_at: Date }>`
      select access_count, updated_at from memory_items where public_id = ${publicId}
    `.execute(db);
    asOutsider();
    const deniedRecall = await call("POST", path("/recall"), { query: "dark mode" });
    expect(deniedRecall.status).toBe(403);
    expect(deniedRecall.body.code).toBe("permission_denied");
    const deniedWrite = await call("POST", path("/items"), { ...base, content: "late note" });
    expect(deniedWrite.status).toBe(403);
    const deniedList = await call("GET", path("/items"));
    expect(deniedList.status).toBe(403);
    const deniedExport = await call("GET", path("/export"));
    expect(deniedExport.status).toBe(403);
    const after = await sql<{ access_count: number; updated_at: Date }>`
      select access_count, updated_at from memory_items where public_id = ${publicId}
    `.execute(db);
    expect(Number(after.rows[0]?.access_count)).toBe(Number(before.rows[0]?.access_count));
    expect(after.rows[0]?.updated_at.toISOString()).toBe(before.rows[0]?.updated_at.toISOString());
    const created = await sql`select 1 from memory_items where org_id = ${orgId} and content = 'late note'`.execute(db);
    expect(created.rows).toHaveLength(0);
  });

  it("resolves optional agent_id to an active agent and rejects unknown ones", async () => {
    const withAgent = await call("POST", `${path("/items")}?agent_id=${agentPublicId}`, {
      ...base,
      scope_type: "user_agent",
      content: "Agent notes: user likes terminal dark mode",
    });
    expect(withAgent.status).toBe(201);

    const recall = await call("POST", path("/recall"), {
      query: "dark mode",
      scopes: ["user_agent"],
      agent_id: agentPublicId,
    });
    expect(recall.status).toBe(200);
    const entries = recall.body.items as Array<{ item: Record<string, unknown> }>;
    expect(entries.map((entry) => entry.item.id)).toContain(withAgent.body.id);

    const unknown = await call("POST", path("/recall"), { query: "dark mode", agent_id: "does-not-exist" });
    expect(unknown.status).toBe(403);
    expect(unknown.body.code).toBe("permission_denied");
    expect(unknown.body.message).toContain("agent_not_active");

    const noAgentContext = await call("POST", path("/recall"), { query: "dark mode", scopes: ["user_agent"] });
    expect(noAgentContext.status).toBe(403);
  });

  it("answers 404 for an unresolvable namespace public id", async () => {
    const response = await call("GET", "/v3/namespaces/ghost-ns/memory/items");
    expect(response.status).toBe(404);
  });

  it("hides confidential rows from non-writers and shows them to writers", async () => {
    const shared = await call("POST", path("/items"), {
      scope_type: "namespace",
      memory_type: "semantic",
      content: "Confidential quarterly dark mode budget",
      sensitivity: "confidential",
    });
    expect(shared.status).toBe(201);
    const asReaderOnly = () => {
      writable = new Set();
    };
    asReaderOnly();
    const hidden = await call("POST", path("/recall"), { query: "dark mode budget", scopes: ["namespace"] });
    expect(hidden.status).toBe(200);
    const hiddenIds = (hidden.body.items as Array<{ item: Record<string, unknown> }>).map((entry) => entry.item.id);
    expect(hiddenIds).not.toContain(shared.body.id);
    writable.add(ownerId);
    const shown = await call("POST", path("/recall"), { query: "dark mode budget", scopes: ["namespace"] });
    const shownIds = (shown.body.items as Array<{ item: Record<string, unknown> }>).map((entry) => entry.item.id);
    expect(shownIds).toContain(shared.body.id);
  });
});
