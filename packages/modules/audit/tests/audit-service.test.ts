import { describe, expect, it } from "vitest";
import { AuditService } from "../src/application/audit-service.js";
import type { AuditLogRepository } from "../src/application/ports.js";
import type { AuditLog, AuditLogQuery } from "../src/domain/audit-log.js";

function logOf(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 11,
    orgId: 7,
    namespaceId: 3,
    actorId: 5,
    action: "document.delete",
    resourceType: "document",
    resourceId: 9,
    before: null,
    after: null,
    decision: null,
    traceId: "trace-1",
    createdAt: new Date("2026-12-18T01:00:00.000Z"),
    ...overrides,
  };
}

class FakeRepository implements AuditLogRepository {
  queries: AuditLogQuery[] = [];
  logs: AuditLog[] = [];
  found: AuditLog | undefined;
  findByIdCalls: Array<{ orgId: number; id: number }> = [];

  async list(query: AuditLogQuery): Promise<AuditLog[]> {
    this.queries.push(query);
    return this.logs;
  }

  async findById(orgId: number, id: number): Promise<AuditLog | undefined> {
    this.findByIdCalls.push({ orgId, id });
    return this.found;
  }
}

describe("AuditService", () => {
  it("scopes list queries to the org, forwards filters and redacts legacy values", async () => {
    const repository = new FakeRepository();
    repository.logs = [
      logOf({
        before: {
          title: "policy",
          email: "alice@example.com",
          nested: { phone: "13800000000", status: "deleted" },
        },
        after: { api_key: "secret", items: [{ token: "t", ok: true }] },
        decision: { allowed: true, reason: "owner", password: "pw" },
      }),
    ];
    const service = new AuditService(repository);
    const from = new Date("2026-12-01T00:00:00.000Z");
    const to = new Date("2026-12-18T00:00:00.000Z");

    const page = await service.list({
      orgId: 7,
      resourceType: "document",
      resourceId: 9,
      actorId: 5,
      action: "document.delete",
      namespaceId: 3,
      from,
      to,
      limit: 1,
    });

    expect(repository.queries).toEqual([
      {
        orgId: 7,
        resourceType: "document",
        resourceId: 9,
        actorId: 5,
        action: "document.delete",
        namespaceId: 3,
        from,
        to,
        limit: 1,
      },
    ]);
    expect(page.items[0]?.before).toEqual({
      title: "policy",
      email: "[REDACTED]",
      nested: { phone: "[REDACTED]", status: "deleted" },
    });
    expect(page.items[0]?.after).toEqual({
      api_key: "[REDACTED]",
      items: [{ token: "[REDACTED]", ok: true }],
    });
    expect(page.items[0]?.decision).toEqual({
      allowed: true,
      reason: "owner",
      password: "[REDACTED]",
    });
    expect(page.nextCursor).not.toBeNull();
  });

  it("round-trips the keyset cursor with exact timestamp and id", async () => {
    const repository = new FakeRepository();
    repository.logs = [
      logOf({ createdAtCursor: "2026-12-18 01:00:00.123456+00" }),
    ];
    const service = new AuditService(repository);

    const first = await service.list({ orgId: 7, limit: 1 });
    expect(first.nextCursor).not.toBeNull();
    await service.list({ orgId: 7, limit: 1, cursor: first.nextCursor ?? "" });

    expect(repository.queries[1]?.cursor).toEqual({
      id: 11,
      createdAt: "2026-12-18 01:00:00.123456+00",
    });
  });

  it("only returns nextCursor when a full page may have more rows", async () => {
    const repository = new FakeRepository();
    repository.logs = [logOf({ id: 2 }), logOf({ id: 1 })];
    const service = new AuditService(repository);

    const page = await service.list({ orgId: 7, limit: 2 });
    expect(page.nextCursor).not.toBeNull();

    repository.logs = [logOf({ id: 2 })];
    const last = await service.list({ orgId: 7, limit: 2 });
    expect(last.nextCursor).toBeNull();
  });

  it("rejects invalid pagination, time range and cursor values", async () => {
    const service = new AuditService(new FakeRepository());
    await expect(service.list({ orgId: 7, limit: 0 })).rejects.toMatchObject({ status: 400 });
    await expect(service.list({ orgId: 7, limit: 201 })).rejects.toMatchObject({ status: 400 });
    await expect(
      service.list({
        orgId: 7,
        from: new Date("2026-12-19T00:00:00.000Z"),
        to: new Date("2026-12-18T00:00:00.000Z"),
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(service.list({ orgId: 7, cursor: "not-a-cursor" })).rejects.toMatchObject({
      status: 400,
    });
  });

  it("gets one log only inside the caller org and redacts stored values", async () => {
    const repository = new FakeRepository();
    repository.found = logOf({ after: { secret: "hidden", status: "deleted" } });
    const service = new AuditService(repository);

    const log = await service.get(7, 11);
    expect(repository.findByIdCalls).toEqual([{ orgId: 7, id: 11 }]);
    expect(log.after).toEqual({ secret: "[REDACTED]", status: "deleted" });

    repository.found = undefined;
    await expect(service.get(7, 12)).rejects.toMatchObject({ status: 404 });
    await expect(service.get(7, 0)).rejects.toMatchObject({ status: 400 });
  });
});
