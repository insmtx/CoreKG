import { PostgresJobQueue, type Db, type JobQueue } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphSearchKind } from "./graph-search-port.js";

export const GRAPH_INDEX_QUEUE = "graph.index";
export const GRAPH_INDEX_JOB_TYPE = "graph.index.target";
const MAX_GENERATIONS = 100;

export interface GraphIndexEnqueuer {
  submit(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: GraphSearchKind;
    targetId: Id;
    version: number;
  }): Promise<{ created: boolean }>;
}

/**
 * Queued jobs (pending/retrying) read authoritative state when they run, so
 * they cover any change arriving before they start and may dedupe. A RUNNING
 * job already holds its snapshot: a change arriving mid-run (alias-only edits
 * keep the version key) must claim the next `#n` generation or the drift-skip
 * would leave the index stale forever. Concurrent jobs are safe — post-embed
 * re-read plus monotonic upsert. Racing callers rely on the unique
 * (queue, idempotency_key) index.
 * shortcut: generations grow unboundedly per target/version; compact terminal
 * generations if the jobs table ever shows pressure.
 */
export function createGraphIndexEnqueuer(db: Db, overrides: { jobs?: JobQueue } = {}): GraphIndexEnqueuer {
  const jobs = overrides.jobs ?? new PostgresJobQueue(db);
  return {
    async submit(input) {
      const base = `graph-index:${input.namespaceId}:${input.targetType}:${input.targetId}:v${input.version}`;
      for (let generation = 1; generation <= MAX_GENERATIONS; generation += 1) {
        const key = generation === 1 ? base : `${base}#${generation}`;
        const result = await jobs.submit({
          queue: GRAPH_INDEX_QUEUE,
          jobType: GRAPH_INDEX_JOB_TYPE,
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          payload: { targetType: input.targetType, targetId: input.targetId, version: input.version },
          idempotencyKey: key,
          maxAttempts: 3,
        });
        if (result.created) return { created: true };
        if (result.job.status === "pending" || result.job.status === "retrying") {
          return { created: false };
        }
      }
      throw new Error(`graph_index_generation_limit:${base}`);
    },
  };
}
