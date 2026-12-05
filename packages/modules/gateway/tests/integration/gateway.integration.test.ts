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
    await sql`insert into api_quotas (public_id, org_id, space_id, period, quota_limit, used)
      values ('qta000000001', ${ORG}, 0, '2026-01-02', 2, 0)`.execute(db());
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
      spaceId: 0,
      apiKeyId: KEY,
      method: "POST",
      path: "/v3/retrieval/query?q=secret",
      status: 200,
      latencyMs: 7,
      traceId: "trace-1",
    });

    const rows = await sql<{ path: string; api_key_id: string; trace_id: string }>`
      select path, api_key_id, trace_id from api_call_logs
    `.execute(db());
    expect(rows.rows).toEqual([
      { path: "/v3/retrieval/query", api_key_id: String(KEY), trace_id: "trace-1" },
    ]);
  });
});
