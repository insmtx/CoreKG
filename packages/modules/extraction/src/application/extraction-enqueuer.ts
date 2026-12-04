import { PostgresJobQueue, type Db, type JobQueue } from "@corekg/framework";
import type { Id } from "@corekg/shared";

export const EXTRACT_QUEUE = "extract";
export const EXTRACT_JOB_TYPE = "graph.extract";
export const PIPELINE_VERSION = "v1";
export const PROMPT_VERSION = "v1";

export interface ExtractionEnqueuer {
  submit(input: {
    orgId: Id;
    graphId: Id;
    versionId: Id;
    runId: Id;
  }): Promise<{ created: boolean }>;
}

/** One job per (graph, document version, pipeline); replays are cheap. */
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
        idempotencyKey: `extract:${input.graphId}:${input.versionId}:${PIPELINE_VERSION}`,
        payload: { runId: input.runId },
        maxAttempts: 3,
      });
      return { created: result.created };
    },
  };
}
