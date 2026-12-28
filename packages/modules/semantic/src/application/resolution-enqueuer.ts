import { PostgresJobQueue, type Db, type Job, type JobQueue } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { ResolutionEnqueuer } from "./resolution-generation.js";

export const RESOLVE_QUEUE = "resolve";
export const RESOLVE_JOB_TYPE = "graph.resolve";
const MAX_GENERATIONS = 100;

/** Terminal jobs never rerun; only these states mean "a run is already going". */
function isActive(job: Job): boolean {
  return job.status === "pending" || job.status === "running" || job.status === "retrying";
}

/**
 * Versioned generation keys: the base key dedupes concurrent triggers, but a
 * finished job must not permanently disable re-triggering, so each new run
 * after a terminal job claims `…#n` (n=2,3,…). Racing callers rely on the
 * unique (queue, idempotency_key) index: one wins, the loser sees the winner's
 * active job and dedupes.
 * shortcut: generations grow unboundedly per graph/entity pair; compact
 * terminal generations if the jobs table ever shows pressure.
 */
export function createResolutionEnqueuer(db: Db, overrides: { jobs?: JobQueue } = {}): ResolutionEnqueuer {
  const jobs = overrides.jobs ?? new PostgresJobQueue(db);
  return {
    async submit(input: { orgId: Id; namespaceId: Id; graphId: Id; entityId: Id }) {
      const base = `resolve:${input.graphId}:${input.entityId}:async`;
      for (let generation = 1; generation <= MAX_GENERATIONS; generation += 1) {
        const key = generation === 1 ? base : `${base}#${generation}`;
        const result = await jobs.submit({
          queue: RESOLVE_QUEUE,
          jobType: RESOLVE_JOB_TYPE,
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          payload: { graphId: input.graphId, entityId: input.entityId },
          idempotencyKey: key,
          maxAttempts: 3,
        });
        if (result.created || isActive(result.job)) return { created: result.created };
      }
      throw new Error(`resolve_generation_limit:${base}`);
    },
  };
}
