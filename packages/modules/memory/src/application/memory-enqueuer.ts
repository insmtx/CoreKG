import { AppError, PostgresJobQueue, type Db, type JobQueue } from "@corekg/framework";

export const MEMORY_QUEUE = "memory";
export const MEMORY_EXTRACT_JOB_TYPE = "memory_extract";

/** One completed chat turn; the job payload is this event verbatim. */
export interface MemoryExtractEvent {
  orgId: number;
  namespaceId: number;
  userId: number;
  sessionId?: number;
  userMessageId: number;
  assistantMessageId: number;
  question: string;
  answer: string;
  agentId?: number;
}

export interface MemoryEnqueuer {
  /** Idempotent per assistant message: a replay never doubles the job. */
  submit(event: MemoryExtractEvent): Promise<{ created: boolean }>;
}

/** Async auto-extraction entry (design §10.2.4): chat turn -> memory queue. */
export function createMemoryEnqueuer(
  db: Db,
  options: { jobs?: JobQueue } = {},
): MemoryEnqueuer {
  const jobs = options.jobs ?? new PostgresJobQueue(db);
  return {
    async submit(event) {
      if (!Number.isInteger(event.assistantMessageId) || event.assistantMessageId <= 0) {
        throw new AppError("invalid_argument", 400, "assistant_message_id_required");
      }
      const result = await jobs.submit({
        queue: MEMORY_QUEUE,
        jobType: MEMORY_EXTRACT_JOB_TYPE,
        orgId: event.orgId,
        namespaceId: event.namespaceId,
        idempotencyKey: `memory:extract:${event.assistantMessageId}`,
        payload: event,
        maxAttempts: 3,
      });
      return { created: result.created };
    },
  };
}
