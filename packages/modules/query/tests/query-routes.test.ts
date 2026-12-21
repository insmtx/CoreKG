import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  queryRunListResponseSchema,
  queryRunResponseSchema,
  querySaveResponseSchema,
  querySourceResponseSchema,
} from "@corekg/contracts";
import { AppError, createId, createServer, type Db, type ModuleContext } from "@corekg/framework";
import { CatalogService, PostgresCatalogRepository } from "@corekg/catalog";
import { FileService, PostgresStorageRepository } from "@corekg/storage";
import { LocalObjectStorage } from "@corekg/integrations";
import type { AuthorizeInput, AuthorizerPrincipal } from "@corekg/permission";
import {
  createQueryModule,
  type QueryExecutionResult,
  type QuerySourcePort,
} from "../src/index.js";
import { useTestDb } from "./support/db.js";

const AGENT_PUBLIC = "agent-active";
const AGENT_INTERNAL = 4242;

function fakeAdapter(
  kind: QuerySourcePort["kind"],
  value: string,
): QuerySourcePort {
  return {
    kind,
    async describe(): Promise<never> {
      throw new Error("unused");
    },
    async execute(): Promise<QueryExecutionResult> {
      return {
        columns: ["value"],
        rows: [[value]],
        rowCount: 1,
        bytesReturned: value.length,
        truncated: false,
        elapsedMs: 1,
      };
    },
  };
}

describe.skipIf(process.env.TEST_DATABASE_URL === undefined)("query routes", () => {
  const db = useTestDb();
  let app: ReturnType<typeof createServer>;
  let dir = "";
  let orgId = 0;
  let principal: AuthorizerPrincipal;
  let readable = new Set<number>();
  let writable = new Set<number>();
  let nsSeq = 300;
  const nsIds = new Map<string, number>();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "corekg-query-routes-test-"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Route Co') returning id
    `.execute(db());
    orgId = Number(org.rows[0]!.id);

    app = createServer({
      service: "query-routes-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    createQueryModule({
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => principal,
      },
      spaces: {
        async resolve(org, publicIds) {
          if (org !== orgId) return [];
          return publicIds
            .map((publicId) => nsIds.get(publicId))
            .filter((id): id is number => id !== undefined);
        },
      },
      authorizer: {
        async require({ principal: who, action, resourceId }: AuthorizeInput) {
          if (who.sysRole === "sys_admin") return;
          const allowed = (action === "write" ? writable : readable).has(Number(who.userId));
          if (!allowed) throw new AppError("permission_denied", 403, "space_denied");
          void resourceId;
        },
      },
      sensitivity: {
        async requireRead({ sensitivity, principal: who }) {
          if (sensitivity === "restricted" && who.sysRole !== "sys_admin") {
            throw new AppError("permission_denied", 403, "restricted_requires_sys_admin");
          }
        },
        async readScope() {
          return { levels: ["public", "internal"], restrictedAllowIds: [] };
        },
      },
      agentDirectory: {
        async findByPublicId(_org, publicId) {
          return publicId === AGENT_PUBLIC ? { id: AGENT_INTERNAL } : undefined;
        },
      },
      files: (d: Db) =>
        new FileService({ db: d, repository: new PostgresStorageRepository(d), storage: new LocalObjectStorage(dir) }),
      catalog: (d: Db) => new CatalogService({ db: d, repository: new PostgresCatalogRepository(d) }),
      adapters: [fakeAdapter("internal_knowledge", "kb-row"), fakeAdapter("internal_memory", "mem-row")],
    }).register?.(app, {
      config: { service: "query-routes-test" },
      logger: app.log,
      db: db(),
    } as unknown as ModuleContext);
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    readable = new Set([7]);
    writable = new Set([7]);
    principal = { kind: "user", userId: 7, orgId };
  });

  const newNamespace = async (): Promise<string> => {
    const publicId = `ns-${createId()}`;
    nsIds.set(publicId, nsSeq++);
    return publicId;
  };

  async function call(
    method: "GET" | "POST",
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

  const sourcePath = (ns: string): string => `/v3/namespaces/${ns}/query/sources`;
  const runPath = (ns: string): string => `/v3/namespaces/${ns}/query/run`;
  const runsPath = (ns: string): string => `/v3/namespaces/${ns}/query/runs`;

  /** GET sources seeds the built-ins; returns public ids keyed by kind. */
  async function seedBuiltins(ns: string): Promise<Record<string, string>> {
    const listed = await call("GET", sourcePath(ns));
    expect(listed.status).toBe(200);
    const items = listed.body.items as Array<Record<string, unknown>>;
    return Object.fromEntries(items.map((item) => [String(item.source_kind), String(item.id)]));
  }

  const runCount = async (): Promise<number> => {
    const rows = await sql<{ n: string }>`select count(*)::text as n from query_runs`.execute(db());
    return Number(rows.rows[0]!.n);
  };

  it("GET sources seeds built-ins per namespace and answers public DTOs only", async () => {
    const nsA = await newNamespace();
    const nsB = await newNamespace();

    const first = await call("GET", sourcePath(nsA));
    expect(first.status).toBe(200);
    const items = first.body.items as Array<Record<string, unknown>>;
    expect(items.map((item) => item.source_kind).sort()).toEqual(["internal_knowledge", "internal_memory"]);
    for (const item of items) {
      expect(querySourceResponseSchema.safeParse(item).success, JSON.stringify(item)).toBe(true);
    }

    const registered = await call("POST", sourcePath(nsA), {
      source_kind: "saas_api",
      owner_module: "acme",
      owner_key: "crm",
      display_name: "CRM API",
    });
    expect(registered.status).toBe(201);
    expect(querySourceResponseSchema.safeParse(registered.body).success).toBe(true);
    expect(typeof registered.body.id).toBe("string");

    // namespace isolation: nsB only ever sees the two built-ins
    const second = await call("GET", sourcePath(nsB));
    const bItems = second.body.items as Array<Record<string, unknown>>;
    expect(bItems).toHaveLength(2);
    expect(JSON.stringify(bItems)).not.toContain("acme");

    const unknown = await call("GET", sourcePath("ghost-ns"));
    expect(unknown.status).toBe(404);
  });

  it("POST sources requires write and rejects credential capabilities", async () => {
    const ns = await newNamespace();
    await seedBuiltins(ns);
    const body = {
      source_kind: "object_files",
      owner_module: "storage",
      owner_key: "files",
      display_name: "Files",
    };

    writable = new Set();
    const denied = await call("POST", sourcePath(ns), body);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("permission_denied");

    writable = new Set([7]);
    const withSecret = await call("POST", sourcePath(ns), { ...body, capabilities: { password: "hunter2" } });
    expect(withSecret.status).toBe(400);
    expect(withSecret.body.code).toBe("invalid_capabilities");
    expect(JSON.stringify(withSecret.body)).not.toContain("hunter2");

    const malformed = await call("POST", sourcePath(ns), { ...body, bogus: 1 });
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe("invalid_argument");

    const created = await call("POST", sourcePath(ns), body);
    expect(created.status).toBe(201);
    const rows = await sql<{ n: string }>`
      select count(*)::text as n from query_sources
      where org_id = ${orgId} and source_kind = 'object_files' and status = 'active'
    `.execute(db());
    expect(Number(rows.rows[0]!.n)).toBe(1);
  });

  it("POST run executes a single source, records a metadata-only run and resolves agent_id", async () => {
    const ns = await newNamespace();
    const ids = await seedBuiltins(ns);

    const run = await call("POST", runPath(ns), {
      mode: "single",
      agent_id: AGENT_PUBLIC,
      targets: [{ source_id: ids.internal_knowledge, query: "SELECT SECRET-SQL", params: ["SECRET-PARAM"] }],
    });
    expect(run.status).toBe(200);
    expect(queryRunResponseSchema.safeParse(run.body).success).toBe(true);
    expect(run.body.status).toBe("succeeded");
    const items = run.body.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]!.source_id).toBe(ids.internal_knowledge);
    expect(items[0]!.status).toBe("succeeded");
    expect(items[0]!.rows).toEqual([["kb-row"]]);
    // the response never carries query text, params or internal ids
    const serialized = JSON.stringify(run.body);
    expect(serialized).not.toContain("SECRET-SQL");
    expect(serialized).not.toContain("SECRET-PARAM");

    const stored = await sql<Record<string, unknown>>`
      select * from query_runs where public_id = ${String(run.body.run_id)}
    `.execute(db());
    expect(stored.rows).toHaveLength(1);
    const row = stored.rows[0]!;
    expect(Number(row.agent_id)).toBe(AGENT_INTERNAL);
    expect(row.run_kind).toBe("single");
    expect(row.status).toBe("succeeded");
    expect(String(row.request_summary)).not.toContain("SECRET-SQL");
    expect(String(row.request_sha256)).toHaveLength(64);

    const ghostAgent = await call("POST", runPath(ns), {
      mode: "single",
      agent_id: "agent-ghost",
      targets: [{ source_id: ids.internal_knowledge }],
    });
    expect(ghostAgent.status).toBe(404);
    expect(ghostAgent.body.code).toBe("agent_not_active");
    expect(await runCount()).toBe(1);

    const twoTargets = await call("POST", runPath(ns), {
      mode: "single",
      targets: [
        { source_id: ids.internal_knowledge },
        { source_id: ids.internal_memory },
      ],
    });
    expect(twoTargets.status).toBe(400);
    expect(twoTargets.body.code).toBe("invalid_argument");
    expect(await runCount()).toBe(1);

    readable = new Set();
    const denied = await call("POST", runPath(ns), {
      mode: "single",
      targets: [{ source_id: ids.internal_knowledge }],
    });
    expect(denied.status).toBe(403);
    expect(await runCount()).toBe(1);
  });

  it("POST run aggregate keeps target order across sources", async () => {
    const ns = await newNamespace();
    const ids = await seedBuiltins(ns);

    const run = await call("POST", runPath(ns), {
      mode: "aggregate",
      targets: [
        { source_id: ids.internal_memory, query: "prefs" },
        { source_id: ids.internal_knowledge, query: "docs" },
      ],
    });
    expect(run.status).toBe(200);
    expect(queryRunResponseSchema.safeParse(run.body).success).toBe(true);
    const items = run.body.items as Array<Record<string, unknown>>;
    expect(items.map((item) => item.source_id)).toEqual([ids.internal_memory, ids.internal_knowledge]);
    expect(items.map((item) => item.rows)).toEqual([[["mem-row"]], [["kb-row"]]]);
    expect(run.body.status).toBe("succeeded");
  });

  it("save requires write, gates sensitivity and answers a governed receipt", async () => {
    const ns = await newNamespace();
    const ids = await seedBuiltins(ns);
    const run = await call("POST", runPath(ns), {
      mode: "single",
      targets: [{ source_id: ids.internal_knowledge }],
    });
    const runId = String(run.body.run_id);
    const savePath = `${runsPath(ns)}/${runId}/save`;
    const payload = { title: "Leads", columns: ["value"], rows: [["kb-row"]] };

    writable = new Set();
    const denied = await call("POST", savePath, payload);
    expect(denied.status).toBe(403);
    writable = new Set([7]);

    const restricted = await call("POST", savePath, { ...payload, sensitivity: "restricted" });
    expect(restricted.status).toBe(403);

    principal = { kind: "user", userId: 7, orgId, sysRole: "sys_admin" };
    readable = new Set();
    writable = new Set();
    const asAdmin = await call("POST", savePath, { ...payload, sensitivity: "restricted" });
    expect(asAdmin.status).toBe(201);
    expect(querySaveResponseSchema.safeParse(asAdmin.body).success).toBe(true);
    expect(Object.keys(asAdmin.body).sort()).toEqual([
      "asset_id",
      "created_at",
      "id",
      "row_count",
      "run_id",
      "title",
    ]);
    expect(asAdmin.body.run_id).toBe(runId);
    expect(typeof asAdmin.body.asset_id).toBe("string");
    const serialized = JSON.stringify(asAdmin.body);
    expect(serialized).not.toContain("storage_uri");
    expect(serialized).not.toContain("file_id");
    expect(serialized).not.toContain("kb-row");

    const saved = await sql<Record<string, unknown>>`
      select sr.*, f.id as file_row from query_saved_results sr
      join storage_files f on f.id = sr.file_id
      where sr.public_id = ${String(asAdmin.body.id)}
    `.execute(db());
    expect(saved.rows).toHaveLength(1);
    expect(String(saved.rows[0]!.title)).toBe("Leads");
    expect(Number(saved.rows[0]!.row_count)).toBe(1);
    expect(saved.rows[0]!.file_row).toBeDefined();

    const missingRun = await call("POST", `${runsPath(ns)}/ghost-run/save`, payload);
    expect(missingRun.status).toBe(404);
    expect(missingRun.body.code).toBe("query_run_not_found");
  });

  it("GET runs lists newest-first summaries with pagination caps", async () => {
    const ns = await newNamespace();
    const ids = await seedBuiltins(ns);
    const first = await call("POST", runPath(ns), {
      mode: "single",
      targets: [{ source_id: ids.internal_knowledge }],
    });
    const second = await call("POST", runPath(ns), {
      mode: "aggregate",
      targets: [
        { source_id: ids.internal_knowledge },
        { source_id: ids.internal_memory },
      ],
    });

    const listed = await call("GET", runsPath(ns));
    expect(listed.status).toBe(200);
    expect(queryRunListResponseSchema.safeParse(listed.body).success).toBe(true);
    const items = listed.body.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items[0]!.id).toBe(String(second.body.run_id));
    expect(items[0]!.run_kind).toBe("aggregate");
    expect(items[0]!.source_count).toBe(2);
    expect(items[1]!.id).toBe(String(first.body.run_id));
    expect(Object.keys(items[0]!).sort()).toEqual([
      "bytes_returned",
      "created_at",
      "elapsed_ms",
      "error_code",
      "id",
      "row_count",
      "run_kind",
      "source_count",
      "status",
      "truncated",
    ]);
    expect(listed.body.limit).toBe(50);
    expect(listed.body.offset).toBe(0);

    const paged = await call("GET", `${runsPath(ns)}?limit=1&offset=1`);
    const pagedItems = paged.body.items as Array<Record<string, unknown>>;
    expect(pagedItems).toHaveLength(1);
    expect(pagedItems[0]!.id).toBe(String(first.body.run_id));
    expect(paged.body.limit).toBe(1);
    expect(paged.body.offset).toBe(1);

    for (const q of ["limit=0", "limit=201", "offset=-1", "limit=abc"]) {
      const bad = await call("GET", `${runsPath(ns)}?${q}`);
      expect(bad.status, q).toBe(400);
      expect(bad.body.code, q).toBe("invalid_argument");
    }

    readable = new Set();
    const denied = await call("GET", runsPath(ns));
    expect(denied.status).toBe(403);
  });
});
