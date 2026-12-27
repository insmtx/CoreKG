import { PostgresJobQueue, type Db, type JobQueue } from "@corekg/framework";
import type { Id } from "@corekg/shared";

export const EXTRACT_QUEUE = "extract";
export const EXTRACT_JOB_TYPE = "graph.extract";
export const PIPELINE_VERSION = "v1";
export const PROMPT_VERSION = "v1";

export interface ExtractionEnqueuer {
  submit(input: {
    orgId: Id;
    runId: Id;
    blockIndex: number;
    inputHash: string;
    attempt: number;
  }): Promise<{ created: boolean }>;
}

/** One job per block attempt; duplicate deliveries dedupe on the idempotency key. */
export function createExtractionEnqueuer(
  db: Db,
  options: { jobs?: JobQueue } = {},
): ExtractionEnqueuer {
  const jobs = options.jobs ?? new PostgresJobQueue(db);
  return {
    async submit(input) {
      const result = await jobs.submit({
        queue: EXTRACT_QUEUE,
        jobType: EXTRACT_JOB_TYPE,
        orgId: input.orgId,
        idempotencyKey: `extract-block:${input.runId}:${input.blockIndex}:${input.inputHash}:${input.attempt}`,
        payload: {
          runId: input.runId,
          blockIndex: input.blockIndex,
          inputHash: input.inputHash,
          attempt: input.attempt,
        },
        maxAttempts: 3,
      });
      return { created: result.created };
    },
  };
}