import { PostgresJobQueue, type Db, type JobQueue } from "@corekg/framework";
import type { ResolutionEnqueuer } from "./resolution-generation.js";

export const RESOLVE_QUEUE = "resolve";
export const RESOLVE_JOB_TYPE = "graph.resolve";

/** One async-stage job per (graph, entity); `entityId: 0` means the namespace. */
export function createResolutionEnqueuer(
  db: Db,
  options: { jobs?: JobQueue } = {},
): ResolutionEnqueuer {
  const jobs = options.jobs ?? new PostgresJobQueue(db);
  return {
    async submit(input) {
      // shortcut: the key dedupes for the job's lifetime; re-triggering after
      // completion needs a generation counter in the key (follow-up task).
      const result = await jobs.submit({
        queue: RESOLVE_QUEUE,
        jobType: RESOLVE_JOB_TYPE,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        idempotencyKey: `resolve:${input.graphId}:${input.entityId}:async`,
        payload: { graphId: input.graphId, entityId: input.entityId },
        maxAttempts: 3,
      });
      return { created: result.created };
    },
  };
}
