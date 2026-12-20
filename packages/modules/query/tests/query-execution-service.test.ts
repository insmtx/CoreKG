import { sql } from "kysely";
import { AppError, createId } from "@corekg/framework";
import { beforeAll, expect, it } from "vitest";
import {
  PostgresQueryRepository,
  QueryExecutionService,
  QuerySourceRegistry,
  QuerySourceService,
  type QueryActor,
  type QueryExecutionInput,
  type QueryExecutionResult,
  type QueryRepository,
  type QuerySourcePort,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

async function captureError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected an AppError");
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const okResult = (rows: QueryExecutionResult["rows"]): QueryExecutionResult => ({
  columns: ["value"],
  rows,
  rowCount: rows.length,
  bytesReturned: 0,
  truncated: false,
  elapsedMs: 1,
});

function fakeSource(
  kind: QuerySourcePort["kind"],
  execute: (input: QueryExecutionInput) => Promise<QueryExecutionResult>,
): QuerySourcePort {
  return {
    kind,
    async describe() {
      throw new Error("unused");
    },
    execute,
  };
}

const SECRETS = ["SECRET-SQL", "SECRET-PARAM", "SECRET-INPUT", "SECRET-ROW"];

describeDb("query execution service", () => {
  const db = useTestDb();
  let orgId = 0;

  beforeAll(async () => {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    orgId = Number(org.rows[0]!.id);
  });

  const setup = (): {
    sources: QuerySourceService;
    registry: QuerySourceRegistry;
    execution: QueryExecutionService;
  } => {
    const repository: QueryRepository = new PostgresQueryRepository(db());
    const sources = new QuerySourceService({ db: db(), repository });
    const registry = new QuerySourceRegistry();
    return {
      sources,
      registry,
      execution: new QueryExecutionService({ db: db(), repository, sources, registry }),
    };
  };

  const register = (
    sources: QuerySourceService,
    namespaceId: number,
    sourceKind: string,
    ownerKey: string,
    capabilities: Record<string, unknown> = {},
  ) =>
    sources.register({
      orgId,
      namespaceId,
      actorId: 7,
      sourceKind,
      ownerModule: "test",
      ownerKey,
      displayName: ownerKey,
      capabilities,
    });

  const userActor = (namespaceId: number, apiKeyId?: number): QueryActor => ({
    orgId,
    namespaceId,
    principal: apiKeyId
      ? { kind: "api_key", userId: 7, orgId, apiKeyId }
      : { kind: "user", userId: 7, orgId },
  });

  const runRow = async (runPublicId: string): Promise<Record<string, unknown>> => {
    const rows = await sql<Record<string, unknown>>`
      select * from query_runs where public_id = ${runPublicId}
    `.execute(db());
    return rows.rows[0]!;
  };

  const runCount = async (): Promise<number> => {
    const rows = await sql<{ n: string }>`select count(*)::text as n from query_runs`.execute(db());
    return Number(rows.rows[0]!.n);
  };

  it("single run succeeds, persists summary/hash/audit/outbox without SQL, params or rows", async () => {
    const { sources, registry, execution } = setup();
    const source = await register(sources, 101, "saas_api", "crm");
    registry.register(fakeSource("saas_api", async () => okResult([["SECRET-ROW"]])));

    const result = await execution.execute(userActor(101), {
      mode: "single",
      targets: [
        { sourceId: source.publicId, query: "SELECT SECRET-SQL", params: ["SECRET-PARAM"], input: { key: "SECRET-INPUT" } },
      ],
    });
    expect(result.status).toBe("succeeded");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      sourceId: source.publicId,
      status: "succeeded",
      rowCount: 1,
      truncated: false,
    });
    expect(result.items[0]!.rows).toEqual([["SECRET-ROW"]]);

    const run = await runRow(result.runPublicId);
    expect(Number(run.id)).toBeGreaterThan(0);
    expect(Number(run.org_id)).toBe(orgId);
    expect(Number(run.namespace_id)).toBe(101);
    expect(run.run_kind).toBe("single");
    expect(run.status).toBe("succeeded");
    expect(run.error_code).toBeNull();
    expect(run.principal_kind).toBe("user");
    expect(Number(run.principal_id)).toBe(7);
    expect(run.agent_id).toBeNull();
    expect((run.source_ids as string[]).map(Number)).toEqual([source.id]);
    expect(Number(run.row_count)).toBe(1);
    expect(Number(run.bytes_returned)).toBeGreaterThan(0);
    expect(run.truncated).toBe(false);
    expect(String(run.request_sha256)).toMatch(/^[0-9a-f]{64}$/);
    const summary = String(run.request_summary);
    expect(summary.length).toBeLessThanOrEqual(2048);
    expect(summary).toContain(source.publicId);
    expect(summary).toContain("query");
    for (const secret of SECRETS) expect(summary).not.toContain(secret);

    const audit = await sql<{ action: string; after: Record<string, unknown> }>`
      select action, "after" as after from audit_logs
      where resource_type = 'query_run' and resource_id = ${Number(run.id)}
    `.execute(db());
    expect(audit.rows.map((a) => a.action)).toEqual(["query.run.executed"]);
    expect(audit.rows[0]!.after).toMatchObject({
      run_kind: "single",
      target_count: 1,
      succeeded_count: 1,
      failed_count: 0,
      row_count: 1,
    });

    const outbox = await sql<{
      aggregate_type: string;
      aggregate_id: string;
      payload: Record<string, unknown>;
    }>`
      select aggregate_type, aggregate_id, payload from outbox_events
      where event_type = 'query.run.executed'
    `.execute(db());
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]!.aggregate_type).toBe("query_run");
    expect(outbox.rows[0]!.aggregate_id).toBe(String(run.id));
    expect(outbox.rows[0]!.payload).toMatchObject({
      run_id: String(run.id),
      run_kind: "single",
      target_count: 1,
      succeeded_count: 1,
      failed_count: 0,
      truncated: false,
    });

    const leaky = JSON.stringify([run, audit.rows, outbox.rows]);
    for (const secret of SECRETS) expect(leaky).not.toContain(secret);
  });

  it("rejects invalid target counts with 400 invalid_targets and stores nothing", async () => {
    const { sources, registry, execution } = setup();
    const a = await register(sources, 102, "saas_api", "a");
    const b = await register(sources, 102, "object_files", "b");
    registry.register(fakeSource("saas_api", async () => okResult([["x"]])));
    registry.register(fakeSource("object_files", async () => okResult([["y"]])));
    const before = await runCount();

    const cases = [
      { mode: "single" as const, targets: [{ sourceId: a.publicId }, { sourceId: b.publicId }] },
      { mode: "aggregate" as const, targets: [] },
      { mode: "aggregate" as const, targets: Array.from({ length: 9 }, () => ({ sourceId: a.publicId })) },
    ];
    for (const input of cases) {
      const error = await captureError(() => execution.execute(userActor(102), input));
      expect(error.code).toBe("invalid_targets");
      expect(error.status).toBe(400);
    }
    expect(await runCount()).toBe(before);
  });

  it("aggregate with a failing source keeps per-item statuses and marks the run failed", async () => {
    const { sources, registry, execution } = setup();
    const good = await register(sources, 103, "saas_api", "good");
    const bad = await register(sources, 103, "object_files", "bad");
    registry.register(fakeSource("saas_api", async () => okResult([["one"], ["two"]])));
    registry.register(
      fakeSource("object_files", async () => {
        throw new AppError("boom_code", 502, "boom with SECRET-DETAIL");
      }),
    );

    const result = await execution.execute(userActor(103), {
      mode: "aggregate",
      targets: [{ sourceId: good.publicId }, { sourceId: bad.publicId }],
    });
    expect(result.status).toBe("failed");
    expect(result.items[0]).toMatchObject({ sourceId: good.publicId, status: "succeeded", rowCount: 2 });
    expect(result.items[1]).toMatchObject({ sourceId: bad.publicId, status: "failed", errorCode: "boom_code" });
    expect(result.items[1]!.rows).toBeUndefined();

    const run = await runRow(result.runPublicId);
    expect(run.status).toBe("failed");
    expect(run.error_code).toBe("boom_code");
    expect(run.row_count).toBe(2);
    expect(JSON.stringify(run)).not.toContain("SECRET-DETAIL");

    const outbox = await sql<{ payload: Record<string, unknown> }>`
      select payload from outbox_events where event_type = 'query.run.executed'
      order by id desc limit 1
    `.execute(db());
    expect(outbox.rows[0]!.payload).toMatchObject({
      succeeded_count: 1,
      failed_count: 1,
      run_kind: "aggregate",
    });
  });

  it("all-failed aggregate returns failed items with query_source_failed and never throws", async () => {
    const { sources, registry, execution } = setup();
    const a = await register(sources, 104, "saas_api", "a");
    const b = await register(sources, 104, "object_files", "b");
    const boom = async (): Promise<QueryExecutionResult> => {
      throw new Error("driver exploded at /secret/path");
    };
    registry.register({ kind: "saas_api", describe: async () => { throw new Error("unused"); }, execute: boom });
    registry.register({ kind: "object_files", describe: async () => { throw new Error("unused"); }, execute: boom });

    const result = await execution.execute(userActor(104), {
      mode: "aggregate",
      targets: [{ sourceId: a.publicId }, { sourceId: b.publicId }],
    });
    expect(result.status).toBe("failed");
    expect(result.items.map((i) => [i.status, i.errorCode])).toEqual([
      ["failed", "query_source_failed"],
      ["failed", "query_source_failed"],
    ]);
    const run = await runRow(result.runPublicId);
    expect(run.status).toBe("failed");
    expect(run.error_code).toBe("query_source_failed");
    expect(run.row_count).toBe(0);
    expect(JSON.stringify(run)).not.toContain("secret/path");
  });

  it("times out a hanging adapter even when it ignores the abort signal", async () => {
    const { sources, registry, execution } = setup();
    const slow = await register(sources, 105, "saas_api", "slow", { timeout_ms: 50 });
    registry.register(
      fakeSource("saas_api", async () => {
        await sleep(2000); // never reached: the service race resolves first
        return okResult([["late"]]);
      }),
    );
    const started = Date.now();
    const result = await execution.execute(userActor(105), {
      mode: "single",
      targets: [{ sourceId: slow.publicId, query: "SELECT 1" }],
    });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result.items[0]).toMatchObject({ status: "failed", errorCode: "query_timeout" });
    const run = await runRow(result.runPublicId);
    expect(run.status).toBe("failed");
    expect(run.error_code).toBe("query_timeout");
  });

  it("passes an abort signal and limits down to the adapter", async () => {
    const { sources, registry, execution } = setup();
    const source = await register(sources, 106, "saas_api", "signal");
    let seen: QueryExecutionInput | undefined;
    registry.register(
      fakeSource("saas_api", async (input) => {
        seen = input;
        return okResult([]);
      }),
    );
    await execution.execute(userActor(106), {
      mode: "single",
      agentId: 55,
      targets: [{ sourceId: source.publicId, query: "SELECT 1" }],
    });
    expect(seen).toBeDefined();
    expect(seen!.signal).toBeInstanceOf(AbortSignal);
    expect(seen!.limits).toEqual({ maxRows: 1000, maxBytes: 5 * 1024 * 1024, timeoutMs: 15_000 });
    expect(seen!.source).toMatchObject({
      publicId: source.publicId,
      sourceKind: "saas_api",
      ownerKey: "signal",
    });
    expect(seen!.agentId).toBe(55);
  });

  it("truncates rows and bytes and flags the run as truncated", async () => {
    const { sources, registry, execution } = setup();
    const many = await register(sources, 107, "saas_api", "many");
    const fat = await register(sources, 107, "object_files", "fat");
    registry.register(
      fakeSource("saas_api", async () => okResult(Array.from({ length: 1200 }, (_, i) => [`row${i}`]))),
    );
    registry.register(
      fakeSource("object_files", async () => okResult([["x".repeat(6 * 1024 * 1024)]])),
    );

    const result = await execution.execute(userActor(107), {
      mode: "aggregate",
      targets: [{ sourceId: many.publicId }, { sourceId: fat.publicId }],
    });
    expect(result.items[0]).toMatchObject({ status: "succeeded", rowCount: 1000, truncated: true });
    expect(result.items[1]).toMatchObject({ status: "succeeded", rowCount: 0, truncated: true });
    // bytesReturned is the serialized empty result, not the dropped 6MiB row.
    expect(result.items[1]!.bytesReturned).toBeLessThan(1024);
    expect(result.items[1]!.rows).toEqual([]);
    const run = await runRow(result.runPublicId);
    expect(run.truncated).toBe(true);
    expect(run.row_count).toBe(1000);
    expect(Number(run.bytes_returned)).toBeLessThanOrEqual(5 * 1024 * 1024);
  });

  it("caps parallel adapter execution at 4 and preserves target order observably", async () => {
    const { sources, registry, execution } = setup();
    const source = await register(sources, 108, "saas_api", "par");
    let active = 0;
    let maxActive = 0;
    registry.register(
      fakeSource("saas_api", async (input) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await sleep(40);
        active -= 1;
        return okResult([[String(input.query)]]);
      }),
    );
    const order = Array.from({ length: 6 }, (_, i) => i);
    const result = await execution.execute(userActor(108), {
      mode: "aggregate",
      targets: order.map((i) => ({ sourceId: source.publicId, query: `order-${i}` })),
    });
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(maxActive).toBeGreaterThanOrEqual(2);
    expect(result.items).toHaveLength(6);
    expect(result.items.every((i) => i.status === "succeeded")).toBe(true);
    expect(result.items.map((i) => i.rows![0]![0])).toEqual(order.map((i) => `order-${i}`));
  });

  it("isolates a synchronous adapter throw and a malformed result into failed items with a run record", async () => {
    const { sources, registry, execution } = setup();
    const sync = await register(sources, 114, "saas_api", "sync");
    const malformed = await register(sources, 114, "object_files", "malformed");
    registry.register({
      kind: "saas_api",
      describe: async () => {
        throw new Error("unused");
      },
      execute: (() => {
        throw new AppError("sync_boom", 502, "sync SECRET-DETAIL");
      }) as QuerySourcePort["execute"],
    });
    registry.register({
      kind: "object_files",
      describe: async () => {
        throw new Error("unused");
      },
      execute: (async () => ({ bogus: true })) as unknown as QuerySourcePort["execute"],
    });

    const result = await execution.execute(userActor(114), {
      mode: "aggregate",
      targets: [{ sourceId: sync.publicId }, { sourceId: malformed.publicId }],
    });
    expect(result.status).toBe("failed");
    expect(result.items.map((i) => [i.status, i.errorCode])).toEqual([
      ["failed", "sync_boom"],
      ["failed", "query_source_failed"],
    ]);
    const run = await runRow(result.runPublicId);
    expect(run.status).toBe("failed");
    expect(run.error_code).toBe("sync_boom");
    expect(JSON.stringify(run)).not.toContain("SECRET-DETAIL");
  });

  it("stores api_key principal_id, agent_id and rejects api_key without apiKeyId", async () => {
    const { sources, registry, execution } = setup();
    const source = await register(sources, 109, "saas_api", "keyed");
    registry.register(fakeSource("saas_api", async () => okResult([["v"]])));

    const result = await execution.execute(userActor(109, 77), {
      mode: "single",
      agentId: 42,
      targets: [{ sourceId: source.publicId }],
    });
    const run = await runRow(result.runPublicId);
    expect(Number(run.principal_id)).toBe(77);
    expect(run.principal_kind).toBe("api_key");
    expect(Number(run.agent_id)).toBe(42);

    const before = await runCount();
    const error = await captureError(() =>
      execution.execute(
        { orgId, namespaceId: 109, principal: { kind: "api_key", userId: 7, orgId } },
        { mode: "single", targets: [{ sourceId: source.publicId }] },
      ),
    );
    expect(error.status).toBe(403);
    expect(error.code).toBe("api_key_principal_required");
    expect(await runCount()).toBe(before);
  });

  it("preflights every target before executing: cross-ns/archived 404, disabled 409, missing adapter 503", async () => {
    const { sources, registry, execution } = setup();
    const before = await runCount();
    const inNs = await register(sources, 110, "saas_api", "in-ns");
    const other = await register(sources, 111, "saas_api", "other");
    const archived = await register(sources, 110, "object_files", "archived");
    const disabled = await register(sources, 110, "olap", "disabled");
    const orphan = await register(sources, 110, "plugin", "orphan");
    await sources.archive({ orgId, namespaceId: 110, publicId: archived.publicId, actorId: 7 });
    await sql`update query_sources set status = 'disabled' where id = ${disabled.id}`.execute(db());
    let executed = 0;
    registry.register(
      fakeSource("saas_api", async () => {
        executed += 1;
        return okResult([["x"]]);
      }),
    );

    const cases: Array<[() => Promise<unknown>, string, number]> = [
      [() => execution.execute(userActor(110), { mode: "single", targets: [{ sourceId: other.publicId }] }), "query_source_not_found", 404],
      [() => execution.execute(userActor(110), { mode: "single", targets: [{ sourceId: archived.publicId }] }), "query_source_not_found", 404],
      [() => execution.execute(userActor(110), { mode: "single", targets: [{ sourceId: disabled.publicId }] }), "query_source_disabled", 409],
      [() => execution.execute(userActor(110), { mode: "single", targets: [{ sourceId: orphan.publicId }] }), "query_source_unavailable", 503],
      [
        () =>
          execution.execute(userActor(110), {
            mode: "aggregate",
            targets: [{ sourceId: inNs.publicId }, { sourceId: other.publicId }],
          }),
        "query_source_not_found",
        404,
      ],
    ];
    for (const [run, code, status] of cases) {
      const error = await captureError(run);
      expect(error.code).toBe(code);
      expect(error.status).toBe(status);
    }
    // Preflight aborted before any execution: the last aggregate never ran its valid target.
    expect(executed).toBe(0);
    expect(await runCount()).toBe(before);
  });

  it("listRuns returns org/ns-scoped newest-first summaries and validates bounds", async () => {
    const { sources, registry, execution } = setup();
    const source = await register(sources, 112, "saas_api", "listed");
    registry.register(fakeSource("saas_api", async () => okResult([["v"]])));
    const first = await execution.execute(userActor(112), { mode: "single", targets: [{ sourceId: source.publicId }] });
    const second = await execution.execute(userActor(112), { mode: "single", targets: [{ sourceId: source.publicId }] });
    const otherSource = await register(sources, 113, "saas_api", "other-ns");
    await execution.execute(userActor(113), { mode: "single", targets: [{ sourceId: otherSource.publicId }] });

    const listed = await execution.listRuns(userActor(112), { limit: 1, offset: 0 });
    expect(listed.map((r) => r.publicId)).toEqual([second.runPublicId]);
    const page2 = await execution.listRuns(userActor(112), { limit: 10, offset: 1 });
    expect(page2.map((r) => r.publicId)).toEqual([first.runPublicId]);
    expect(listed[0]!.sourceIds).toEqual([source.id]);
    expect(listed[0]!.runKind).toBe("single");

    for (const bounds of [{ limit: 0, offset: 0 }, { limit: 201, offset: 0 }, { limit: 10, offset: -1 }, { limit: 1.5, offset: 0 }]) {
      const error = await captureError(() => execution.listRuns(userActor(112), bounds));
      expect(error.code).toBe("invalid_argument");
      expect(error.status).toBe(400);
    }
  });
});
