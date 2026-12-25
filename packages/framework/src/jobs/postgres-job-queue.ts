import { sql } from "kysely";
import type { Db } from "../db/client.js";
import { createId } from "../id/public-id.js";
import type {
  ClaimJobsInput,
  DeadLettersInput,
  Job,
  JobListPage,
  JobQueue,
  ListJobsInput,
  SubmitJobInput,
  SubmitJobResult,
} from "./types.js";

interface JobRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  queue: string;
  job_type: string;
  payload: unknown;
  status: Job["status"];
  priority: number;
  idempotency_key: string;
  attempts: number;
  max_attempts: number;
  available_at: Date;
  locked_at: Date | null;
  locked_by: string;
  lease_expires_at: Date | null;
  last_error: string;
  dead_letter_at: Date | null;
  cancel_requested: boolean;
  progress: number;
  trace_id: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
}

export interface PostgresJobQueueOptions {
  /** How long a claim is valid before another worker may recover the job. */
  leaseMs?: number;
}

/**
 * PostgreSQL job queue. Claims use FOR UPDATE SKIP LOCKED so any number of
 * processes can share the table without double processing.
 */
export class PostgresJobQueue implements JobQueue {
  private readonly leaseMs: number;

  constructor(
    private readonly db: Db,
    options: PostgresJobQueueOptions = {},
  ) {
    this.leaseMs = options.leaseMs ?? 30_000;
  }

  async submit(input: SubmitJobInput): Promise<SubmitJobResult> {
    const idempotencyKey = input.idempotencyKey ?? "";
    const namespaceId = input.namespaceId ?? 0;
    const result = await sql<JobRow>`
      insert into jobs (
        public_id, org_id, namespace_id, queue, job_type, payload, priority,
        idempotency_key, max_attempts, available_at, trace_id, created_by
      ) values (
        ${createId()}, ${input.orgId ?? 0}, ${namespaceId}, ${input.queue},
        ${input.jobType}, ${JSON.stringify(input.payload ?? {})}::jsonb,
        ${input.priority ?? 0}, ${idempotencyKey}, ${input.maxAttempts ?? 5},
        ${input.availableAt === undefined ? sql`now()` : input.availableAt},
        ${input.traceId ?? ""}, ${input.createdBy ?? 0}
      )
      on conflict (queue, idempotency_key) where idempotency_key <> '' do nothing
      returning *
    `.execute(this.db);

    const inserted = result.rows[0];
    if (inserted !== undefined) {
      return { job: toJob(inserted), created: true };
    }

    const existing = await sql<JobRow>`
      select * from jobs where queue = ${input.queue} and idempotency_key = ${idempotencyKey}
    `.execute(this.db);
    return { job: toJob(existing.rows[0]!), created: false };
  }

  async claim(input: ClaimJobsInput): Promise<Job[]> {
    // A worker that died left status='running'; take its lease back. A canceled
    // job must finish here or it can never be claimed again.
    await sql`
      update jobs set
        status = case
          when cancel_requested then 'canceled'
          when attempts >= max_attempts then 'dead_letter'
          else 'pending'
        end,
        finished_at = case when cancel_requested then now() else finished_at end,
        dead_letter_at = case
          when not cancel_requested and attempts >= max_attempts then now()
          else dead_letter_at
        end,
        locked_at = null, locked_by = '', lease_expires_at = null, updated_at = now()
      where status = 'running' and lease_expires_at is not null and lease_expires_at < now()
    `.execute(this.db);

    const result = await sql<JobRow>`
      update jobs set
        status = 'running', attempts = attempts + 1, locked_at = now(),
        locked_by = ${input.workerId},
        lease_expires_at = now() + (${Math.min(Math.max(input.leaseMs ?? this.leaseMs, 60_000), 7_200_000)} * interval '1 millisecond'),
        updated_at = now()
      where id in (
        select id from jobs
        where queue = any(${input.queues})
          and status in ('pending', 'retrying')
          and available_at <= now()
          and cancel_requested = false
        order by priority desc, available_at asc, id asc
        limit ${input.limit}
        for update skip locked
      )
      returning *
    `.execute(this.db);
    return result.rows.map(toJob);
  }

  async heartbeat(jobId: number, workerId: string): Promise<void> {
    await sql`
      update jobs set
        lease_expires_at = now() + (${this.leaseMs} * interval '1 millisecond'),
        updated_at = now()
      where id = ${jobId} and locked_by = ${workerId} and status = 'running'
    `.execute(this.db);
  }

  async succeed(jobId: number, workerId: string): Promise<void> {
    await sql`
      update jobs set
        status = 'succeeded', progress = 100, finished_at = now(), updated_at = now(),
        locked_at = null, locked_by = '', lease_expires_at = null
      where id = ${jobId} and locked_by = ${workerId} and status = 'running'
    `.execute(this.db);
  }

  async retry(jobId: number, error: string, backoffMs: number, workerId: string): Promise<void> {
    await sql`
      update jobs set
        status = case when attempts >= max_attempts then 'dead_letter' else 'retrying' end,
        dead_letter_at = case when attempts >= max_attempts then now() else dead_letter_at end,
        available_at = case
          when attempts >= max_attempts then available_at
          else now() + (${backoffMs} * interval '1 millisecond')
        end,
        last_error = ${error}, locked_at = null, locked_by = '', lease_expires_at = null,
        updated_at = now()
      where id = ${jobId} and locked_by = ${workerId} and status = 'running'
    `.execute(this.db);
  }

  async fail(jobId: number, error: string, workerId: string): Promise<void> {
    await sql`
      update jobs set
        status = 'failed', last_error = ${error}, finished_at = now(), updated_at = now(),
        locked_at = null, locked_by = '', lease_expires_at = null
      where id = ${jobId} and locked_by = ${workerId} and status = 'running'
    `.execute(this.db);
  }

  async cancel(jobId: number): Promise<void> {
    // Cancel immediately, including a running job: its settlement update is
    // fenced by locked_by/status and can no longer change the outcome.
    await sql`
      update jobs set
        cancel_requested = true,
        status = 'canceled',
        finished_at = now(),
        locked_at = null, locked_by = '', lease_expires_at = null,
        updated_at = now()
      where id = ${jobId} and status in ('pending', 'retrying', 'running')
    `.execute(this.db);
  }

  async deadLetters(input: DeadLettersInput): Promise<Job[]> {
    const queueFilter = input.queue === undefined ? sql`` : sql`and queue = ${input.queue}`;
    const result = await sql<JobRow>`
      select * from jobs
      where status = 'dead_letter' ${queueFilter}
      order by dead_letter_at desc nulls last, id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map(toJob);
  }

  async list(input: ListJobsInput): Promise<JobListPage> {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const status = input.status ?? null;
    const queue = input.queue ?? null;
    const jobType = input.jobType ?? null;
    const cursor = input.cursor ?? null;
    const result = await sql<JobRow>`
      select * from jobs
      where org_id = ${input.orgId}
        and namespace_id = ${input.namespaceId}
        and (${status}::text is null or status = ${status})
        and (${queue}::text is null or queue = ${queue})
        and (${jobType}::text is null or job_type = ${jobType})
        and (${cursor}::bigint is null or id < ${cursor})
      order by id desc
      limit ${limit + 1}
    `.execute(this.db);
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      items: rows.map(toJob),
      nextCursor: hasMore && last !== undefined ? String(last.id) : null,
    };
  }
}

function toJob(row: JobRow): Job {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    queue: row.queue,
    jobType: row.job_type,
    payload: row.payload,
    status: row.status,
    priority: row.priority,
    idempotencyKey: row.idempotency_key,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    availableAt: row.available_at,
    lockedAt: row.locked_at,
    lockedBy: row.locked_by,
    leaseExpiresAt: row.lease_expires_at,
    lastError: row.last_error,
    deadLetterAt: row.dead_letter_at,
    cancelRequested: row.cancel_requested,
    progress: row.progress,
    traceId: row.trace_id,
    createdBy: Number(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}
