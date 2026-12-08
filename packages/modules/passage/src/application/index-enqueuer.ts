import { PostgresJobQueue, type Db, type JobQueue } from "@corekg/framework";

export const INDEX_QUEUE = "index";
export const INDEX_JOB_TYPE = "document.index";
export const REEMBED_JOB_TYPE = "index.reembed";

export interface PassageIndexEnqueuer {
  submit(versionId: number): Promise<{ created: boolean }>;
  /** Step-aware submit: the job reports `pipeline.step.completed` when it finishes. */
  submitStep(input: {
    versionId: number;
    runId: number;
    stepId: number;
    stepNo: number;
    orgId: number;
    spaceId: number;
  }): Promise<{ created: boolean }>;
  submitReembed(input: { orgId: number; profileId: number }): Promise<{ created: boolean }>;
}

/** Submits `document.index` / `index.reembed` jobs; keys make repeats cheap. */
export function createPassageIndexEnqueuer(
  db: Db,
  options: { jobs?: JobQueue; now?: () => Date } = {},
): PassageIndexEnqueuer {
  const jobs = options.jobs ?? new PostgresJobQueue(db);
  const now = options.now ?? (() => new Date());
  return {
    async submit(versionId) {
      const result = await jobs.submit({
        queue: INDEX_QUEUE,
        jobType: INDEX_JOB_TYPE,
        idempotencyKey: `index:${versionId}:v1`,
        payload: { versionId },
        maxAttempts: 5,
      });
      return { created: result.created };
    },
    async submitStep(input) {
      const result = await jobs.submit({
        queue: INDEX_QUEUE,
        jobType: INDEX_JOB_TYPE,
        orgId: input.orgId,
        spaceId: input.spaceId,
        // shortcut: keying by version dedupes across runs; include runId when re-running a version becomes possible.
        idempotencyKey: `index:${input.versionId}:v2`,
        payload: {
          versionId: input.versionId,
          runId: input.runId,
          stepId: input.stepId,
          stepNo: input.stepNo,
        },
        maxAttempts: 5,
      });
      return { created: result.created };
    },
    async submitReembed(input) {
      const day = now().toISOString().slice(0, 10);
      const result = await jobs.submit({
        queue: INDEX_QUEUE,
        jobType: REEMBED_JOB_TYPE,
        orgId: input.orgId,
        idempotencyKey: `reembed:${input.orgId}:${input.profileId}:${day}`,
        payload: { orgId: input.orgId, profileId: input.profileId },
        maxAttempts: 3,
      });
      return { created: result.created };
    },
  };
}
