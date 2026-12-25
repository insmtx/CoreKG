import type { FastifyRequest } from "fastify";
import { taskListQuerySchema } from "@corekg/contracts";
import { AppError } from "../errors/app-error.js";
import type { AppServer } from "../http/server.js";
import type { Job, JobQueue } from "./types.js";

export interface TaskPrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
  sysRole?: string | undefined;
}

export interface TaskAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): TaskPrincipal;
}

export interface TaskRouteDeps {
  authenticator: TaskAuthenticator;
  /** Resolves the namespace and enforces write access; throws 404/403 on failure. */
  authorizeNamespace(principal: TaskPrincipal, namespacePublicId: string): Promise<number>;
  queue: Pick<JobQueue, "list">;
}

function taskDto(job: Job, namespacePublicId: string) {
  return {
    id: job.publicId,
    namespace_id: namespacePublicId,
    queue: job.queue,
    job_type: job.jobType,
    status: job.status,
    priority: job.priority,
    attempts: job.attempts,
    max_attempts: job.maxAttempts,
    progress: job.progress,
    last_error: job.lastError,
    trace_id: job.traceId,
    available_at: job.availableAt.toISOString(),
    created_at: job.createdAt.toISOString(),
    updated_at: job.updatedAt.toISOString(),
    finished_at: job.finishedAt === null ? null : job.finishedAt.toISOString(),
    dead_letter_at: job.deadLetterAt === null ? null : job.deadLetterAt.toISOString(),
    cancel_requested: job.cancelRequested,
  };
}

/**
 * Namespace-scoped read-only task list. Payloads, idempotency keys, worker ids
 * and internal numeric ids stay server-side.
 */
export function registerTaskRoutes(app: AppServer, deps: TaskRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.get("/v3/namespaces/:id/tasks", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const namespaceId = await deps.authorizeNamespace(principal, id);
    const parsed = taskListQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_query");
    }
    const query = parsed.data;
    const page = await deps.queue.list({
      orgId: principal.orgId,
      namespaceId,
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.queue === undefined ? {} : { queue: query.queue }),
      ...(query.job_type === undefined ? {} : { jobType: query.job_type }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return {
      items: page.items.map((job) => taskDto(job, id)),
      next_cursor: page.nextCursor,
    };
  });
}
