import { sql } from "kysely";
import { beforeAll, expect, it } from "vitest";
import { PostgresGatewayRepository } from "../../src/infrastructure/postgres-gateway.repository.js";
import { describeDb, useTestDb } from "../support/db.js";

const ORG = 100;
const KEY = 900;

describeDb("postgres gateway repository", () => {
  const db = useTestDb();
  let repository: PostgresGatewayRepository;

  beforeAll(async () => {
    await sql`insert into organizations (id, public_id, name)
      values (${ORG}, 'org000000100', 'org')`.execute(db());
    repository = new PostgresGatewayRepository(db());
  });

  it("allows the limit then denies the next request in the same window", async () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const input = {
      orgId: ORG,
      apiKeyId: KEY,
      bucket: "read" as const,
      limit: 2,
      windowMs: 60_000,
      now,
    };

    expect((await repository.consumeRate(input)).allowed).toBe(true);
    expect((await repository.consumeRate(input)).allowed).toBe(true);
    const denied = await repository.consumeRate(input);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBe(60);
  });

  it("starts a fresh window when the clock advances", async () => {
    const later = new Date("2026-01-01T00:01:00.000Z");
    const decision = await repository.consumeRate({
      orgId: ORG,
      apiKeyId: KEY,
      bucket: "read",
      limit: 1,
      windowMs: 60_000,
      now: later,
    });
    expect(decision.allowed).toBe(true);
  });

  it("denies once the daily quota is used up", async () => {
    await sql`insert into api_quotas (
        public_id, org_id, space_id, namespace_id, period, quota_limit, used
      ) values ('qta000000001', ${ORG}, 0, 0, '2026-01-02', 2, 0)`.execute(db());
    const input = {
      orgId: ORG,
      period: "2026-01-02",
      now: new Date("2026-01-02T10:00:00.000Z"),
    };

    expect((await repository.consumeQuota(input)).allowed).toBe(true);
    expect((await repository.consumeQuota(input)).allowed).toBe(true);
    const denied = await repository.consumeQuota(input);
    expect(denied.allowed).toBe(false);
    expect(denied.used).toBe(2);
  });

  it("keeps a call log without the query string", async () => {
    await repository.recordCall({
      orgId: ORG,
      namespaceId: 7,
      apiKeyId: KEY,
      method: "POST",
      path: "/v3/retrieval/query?q=secret",
      status: 200,
      latencyMs: 7,
      traceId: "trace-1",
    });

    const rows = await sql<{
      path: string;
      space_id: string;
      namespace_id: string;
      api_key_id: string;
      trace_id: string;
    }>`
      select path, space_id, namespace_id, api_key_id, trace_id from api_call_logs
    `.execute(db());
    expect(rows.rows).toEqual([
      {
        path: "/v3/retrieval/query",
        space_id: "7",
        namespace_id: "7",
        api_key_id: String(KEY),
        trace_id: "trace-1",
      },
    ]);
  });

  it("treats the org-level quota row as namespace 0 and ignores namespace-scoped rows", async () => {
    await sql`insert into api_quotas (
        public_id, org_id, space_id, namespace_id, period, quota_limit, used
      ) values
      ('qta000000002', ${ORG}, 0, null, '2026-01-03', 1, 0),
      ('qta000000003', ${ORG}, 9, 9, '2026-01-03', 1, 0)`.execute(db());
    const input = {
      orgId: ORG,
      period: "2026-01-03",
      now: new Date("2026-01-03T10:00:00.000Z"),
    };

    expect((await repository.consumeQuota(input)).allowed).toBe(true);
    const denied = await repository.consumeQuota(input);
    expect(denied.allowed).toBe(false);
    expect(denied.used).toBe(1);
    const rows = await sql<{ namespace_id: string; used: string }>`
      select namespace_id, used from api_quotas
      where period = '2026-01-03'
      order by public_id
    `.execute(db());
    expect(rows.rows).toEqual([
      { namespace_id: "0", used: "1" },
      { namespace_id: "9", used: "0" },
    ]);
  });
});
