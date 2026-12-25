import { describe, expect, it } from "vitest";
import { AppError, createServer } from "../src/index.js";
import { registerTaskRoutes, type TaskAuthenticator } from "../src/index.js";
import type { Job, JobListPage, JobQueue, ListJobsInput } from "../src/index.js";

function jobOf(overrides: Partial<Job> = {}): Job {
  return {
    id: 42,
    publicId: "job_public",
    orgId: 7,
    namespaceId: 5,
    queue: "parse",
    jobType: "parse.document",
    payload: { secret: "do-not-leak" },
    status: "failed",
    priority: 3,
    idempotencyKey: "private-key",
    attempts: 2,
    maxAttempts: 5,
    availableAt: new Date("2026-12-20T01:00:00.000Z"),
    lockedAt: null,
    lockedBy: "worker-secret",
    leaseExpiresAt: null,
    lastError: "parser failed",
    deadLetterAt: null,
    cancelRequested: false,
    progress: 40,
    traceId: "trace-1",
    createdBy: 99,
    createdAt: new Date("2026-12-20T00:00:00.000Z"),
    updatedAt: new Date("2026-12-20T00:01:00.000Z"),
    finishedAt: new Date("2026-12-20T00:02:00.000Z"),
    ...overrides,
  };
}

class FakeQueue {
  calls: ListJobsInput[] = [];
  page: JobListPage = { items: [], nextCursor: null };

  async list(input: ListJobsInput): Promise<JobListPage> {
    this.calls.push(input);
    return this.page;
  }
}

function harness(options: {
  authenticated?: boolean;
  authorize?: (namespaceId: string) => Promise<number>;
  queue?: FakeQueue;
} = {}) {
  const queue = options.queue ?? new FakeQueue();
  const authCalls: Array<{ namespaceId: string; action: string }> = [];
  const authenticator: TaskAuthenticator = {
    authenticate: async (request) => {
      if (options.authenticated === false || request.headers.authorization !== "Bearer tok") {
        throw new AppError("unauthenticated", 401, "unauthenticated");
      }
    },
    principalOf: () => ({ kind: "user", userId: 3, orgId: 7 }),
  };
  const app = createServer({
    service: "task-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerTaskRoutes(app, {
    authenticator,
    queue: queue as unknown as Pick<JobQueue, "list">,
    authorizeNamespace: async (_principal, namespaceId) => {
      authCalls.push({ namespaceId, action: "write" });
      if (options.authorize !== undefined) {
        return options.authorize(namespaceId);
      }
      if (namespaceId === "missing") {
        throw new AppError("not_found", 404, "namespace not found");
      }
      if (namespaceId === "dry") {
        throw new AppError("permission_denied", 403, "permission_denied");
      }
      return 5;
    },
  });
  return { app, queue, authCalls };
}

const auth = { authorization: "Bearer tok" };

describe("task routes", () => {
  it("requires authentication", async () => {
    const { app } = harness({ authenticated: false });
    const response = await app.inject({
      method: "GET",
      url: "/v3/namespaces/ns_1/tasks",
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("resolves the namespace, authorizes write access and forwards filters", async () => {
    const queue = new FakeQueue();
    queue.page = {
      items: [jobOf()],
      nextCursor: "42",
    };
    const { app, authCalls } = harness({ queue });
    const response = await app.inject({
      method: "GET",
      url: "/v3/namespaces/ns_1/tasks?status=failed&queue=parse&job_type=parse.document&cursor=99&limit=1",
      headers: auth,
    });

    expect(response.statusCode).toBe(200);
    expect(authCalls).toEqual([{ namespaceId: "ns_1", action: "write" }]);
    expect(queue.calls).toEqual([
      {
        orgId: 7,
        namespaceId: 5,
        status: "failed",
        queue: "parse",
        jobType: "parse.document",
        cursor: 99,
        limit: 1,
      },
    ]);
    expect(response.json()).toEqual({
      items: [
        {
          id: "job_public",
          namespace_id: "ns_1",
          queue: "parse",
          job_type: "parse.document",
          status: "failed",
          priority: 3,
          attempts: 2,
          max_attempts: 5,
          progress: 40,
          last_error: "parser failed",
          trace_id: "trace-1",
          available_at: "2026-12-20T01:00:00.000Z",
          created_at: "2026-12-20T00:00:00.000Z",
          updated_at: "2026-12-20T00:01:00.000Z",
          finished_at: "2026-12-20T00:02:00.000Z",
          dead_letter_at: null,
          cancel_requested: false,
        },
      ],
      next_cursor: "42",
    });
    expect(response.body).not.toContain("do-not-leak");
    expect(response.body).not.toContain("private-key");
    expect(response.body).not.toContain("worker-secret");
    await app.close();
  });

  it("propagates namespace authorization failures", async () => {
    const { app } = harness();
    for (const [namespaceId, expected] of [
      ["missing", 404],
      ["dry", 403],
    ] as const) {
      const response = await app.inject({
        method: "GET",
        url: `/v3/namespaces/${namespaceId}/tasks`,
        headers: auth,
      });
      expect(response.statusCode).toBe(expected);
    }
    await app.close();
  });

  it("rejects invalid filters with 400", async () => {
    const { app } = harness();
    const response = await app.inject({
      method: "GET",
      url: "/v3/namespaces/ns_1/tasks?status=bogus&limit=0",
      headers: auth,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "invalid_argument" });
    await app.close();
  });
});
