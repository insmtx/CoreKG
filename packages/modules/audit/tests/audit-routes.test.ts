import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import { AuditService } from "../src/application/audit-service.js";
import type { AuditLogRepository } from "../src/application/ports.js";
import type { AuditLog, AuditLogQuery } from "../src/domain/audit-log.js";
import {
  registerAuditRoutes,
  type AuditPrincipal,
} from "../src/interfaces/audit.routes.js";

function logOf(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 11,
    orgId: 7,
    deptId: 4,
    namespaceId: 3,
    actorId: 5,
    action: "document.delete",
    resourceType: "document",
    resourceId: 9,
    before: { status: "active" },
    after: { email: "alice@example.com", status: "deleted" },
    decision: { reason: "ok", token: "secret" },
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

function harness(options: { principal?: AuditPrincipal; authenticated?: boolean } = {}) {
  const repository = new FakeRepository();
  const service = new AuditService(repository);
  const principal = options.principal ?? { orgId: 7, userId: 1, sysRole: "sys_admin" };
  const app = createServer({
    service: "audit-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerAuditRoutes(app, {
    service,
    authenticator: {
      authenticate: async (request) => {
        if (options.authenticated === false || request.headers.authorization !== "Bearer tok") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => principal,
    },
  });
  return { app, repository };
}

const auth = { authorization: "Bearer tok" };

describe("audit routes", () => {
  it("rejects unauthenticated and non-admin callers", async () => {
    const unauthenticated = harness({ authenticated: false });
    const response = await unauthenticated.app.inject({ method: "GET", url: "/v3/audit-logs" });
    expect(response.statusCode).toBe(401);
    await unauthenticated.app.close();

    const viewer = harness({ principal: { orgId: 7, userId: 2, sysRole: "member" } });
    const forbidden = await viewer.app.inject({
      method: "GET",
      url: "/v3/audit-logs",
      headers: auth,
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ code: "permission_denied" });
    await viewer.app.close();
  });

  it("lists org-scoped logs with filters and redacts legacy values", async () => {
    const { app, repository } = harness();
    repository.logs = [logOf()];
    const response = await app.inject({
      method: "GET",
      url: "/v3/audit-logs?resource_type=document&resource_id=9&actor_id=5&action=document.delete&namespace_id=3&from=2026-12-01T00:00:00.000Z&to=2026-12-18T00:00:00.000Z&limit=1",
      headers: auth,
    });

    expect(response.statusCode).toBe(200);
    expect(repository.queries).toEqual([
      {
        orgId: 7,
        resourceType: "document",
        resourceId: 9,
        actorId: 5,
        action: "document.delete",
        namespaceId: 3,
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-18T00:00:00.000Z"),
        limit: 1,
      },
    ]);
    expect(response.json()).toMatchObject({
      items: [
        {
          id: "11",
          org_id: "7",
          dept_id: "4",
          namespace_id: "3",
          actor_id: "5",
          resource_type: "document",
          resource_id: "9",
          before: { status: "active" },
          after: { email: "[REDACTED]", status: "deleted" },
          decision: { reason: "ok", token: "[REDACTED]" },
        },
      ],
      next_cursor: expect.any(String),
    });
    await app.close();
  });

  it("rejects invalid query filters with 400", async () => {
    const { app } = harness();
    const response = await app.inject({
      method: "GET",
      url: "/v3/audit-logs?limit=0",
      headers: auth,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "invalid_argument" });
    await app.close();
  });

  it("returns detail only for the caller org and redacts stored values", async () => {
    const { app, repository } = harness();
    repository.found = logOf();
    const response = await app.inject({
      method: "GET",
      url: "/v3/audit-logs/11",
      headers: auth,
    });
    expect(response.statusCode).toBe(200);
    expect(repository.findByIdCalls).toEqual([{ orgId: 7, id: 11 }]);
    expect(response.json()).toMatchObject({
      id: "11",
      org_id: "7",
      after: { email: "[REDACTED]", status: "deleted" },
      decision: { reason: "ok", token: "[REDACTED]" },
    });
    await app.close();
  });

  it("exports filtered logs as JSONL and CSV with redaction", async () => {
    const { app, repository } = harness();
    repository.logs = [logOf()];
    const jsonl = await app.inject({
      method: "GET",
      url: "/v3/audit-logs/export?format=jsonl&dept_id=4&action=document.delete&limit=10",
      headers: auth,
    });
    expect(jsonl.statusCode).toBe(200);
    expect(jsonl.headers["content-type"]).toContain("application/x-ndjson");
    expect(jsonl.headers["content-disposition"]).toContain('attachment; filename="audit-logs-');
    expect(jsonl.headers["x-export-count"]).toBe("1");
    expect(repository.queries.at(-1)).toMatchObject({
      orgId: 7,
      deptId: 4,
      action: "document.delete",
      limit: 10,
    });
    const line = JSON.parse(jsonl.body.trim()) as Record<string, unknown>;
    expect(line).toMatchObject({
      id: "11",
      org_id: "7",
      dept_id: "4",
      namespace_id: "3",
      after: { email: "[REDACTED]", status: "deleted" },
    });

    const csv = await app.inject({
      method: "GET",
      url: "/v3/audit-logs/export?format=csv&limit=10",
      headers: auth,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.split("\r\n")[0]).toBe(
      "id,created_at,org_id,dept_id,namespace_id,actor_id,action,resource_type,resource_id,trace_id,before,after,decision",
    );
    expect(csv.body).toContain('"{""email"":""[REDACTED]"",""status"":""deleted""}"');
  });

  it("rejects invalid export queries and non-admin callers", async () => {
    const { app } = harness();
    const bad = await app.inject({
      method: "GET",
      url: "/v3/audit-logs/export?format=xml",
      headers: auth,
    });
    expect(bad.statusCode).toBe(400);
    const viewer = harness({ principal: { orgId: 7, userId: 2, sysRole: "member" } });
    const forbidden = await viewer.app.inject({
      method: "GET",
      url: "/v3/audit-logs/export",
      headers: auth,
    });
    expect(forbidden.statusCode).toBe(403);
    await app.close();
    await viewer.app.close();
  });

  it("returns 404 for another org's log and 400 for an invalid id", async () => {
    const { app, repository } = harness();
    repository.found = undefined;
    const missing = await app.inject({
      method: "GET",
      url: "/v3/audit-logs/12",
      headers: auth,
    });
    expect(missing.statusCode).toBe(404);

    const invalid = await app.inject({
      method: "GET",
      url: "/v3/audit-logs/abc",
      headers: auth,
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });
});
