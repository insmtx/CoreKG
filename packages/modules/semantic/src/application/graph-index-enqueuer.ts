import { PostgresJobQueue, type Db, type Job, type JobQueue } from "@corekg/framework";
import type { Id } from "@corekg/shared";

export const GRAPH_INDEX_QUEUE = "graph.index";
export const GRAPH_INDEX_JOB_TYPE = "graph.index.entity";
const MAX_GENERATIONS = 100;

export interface GraphIndexEnqueuer {
  submit(input: { orgId: Id; namespaceId: Id; entityId: Id; version: number }): Promise<{ created: boolean }>;
}

/** Terminal jobs never rerun; only these states mean "a run is already going". */
function isActive(job: Job): boolean {
  return job.status === "pending" || job.status === "running" || job.status === "retrying";
}

/**
 * Version-keyed dedupe (mirrors the resolve enqueuer): the base key carries
 * the aggregate version so one write burst enqueues one job; alias-only
 * updates keep the version, so a finished job claims `…#n` instead of
 * permanently disabling re-indexing. Racing callers rely on the unique
 * (queue, idempotency_key) index.
 * shortcut: generations grow unboundedly per entity/version; compact terminal
 * generations if the jobs table ever shows pressure.
 */
export function createGraphIndexEnqueuer(db: Db, overrides: { jobs?: JobQueue } = {}): GraphIndexEnqueuer {
  const jobs = overrides.jobs ?? new PostgresJobQueue(db);
  return {
    async submit(input) {
      const base = `graph-index:${input.namespaceId}:${input.entityId}:v${input.version}`;
      for (let generation = 1; generation <= MAX_GENERATIONS; generation += 1) {
        const key = generation === 1 ? base : `${base}#${generation}`;
        const result = await jobs.submit({
          queue: GRAPH_INDEX_QUEUE,
          jobType: GRAPH_INDEX_JOB_TYPE,
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          payload: { entityId: input.entityId },
          idempotencyKey: key,
          maxAttempts: 3,
        });
        if (result.created || isActive(result.job)) return { created: result.created };
      }
      throw new Error(`graph_index_generation_limit:${base}`);
    },
  };
}
