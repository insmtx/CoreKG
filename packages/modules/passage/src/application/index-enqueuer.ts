import { AppError, PostgresJobQueue, type Db, type JobQueue } from "@corekg/framework";
import { CHUNKER_VERSION } from "../domain/passage.js";
import { resolveChunkerStrategy } from "./chunker-strategy.js";

export const INDEX_QUEUE = "index";
export const INDEX_JOB_TYPE = "document.index";
export const REEMBED_JOB_TYPE = "index.reembed";

export interface PassageIndexEnqueuer {
  submit(
    versionId: number,
    options?: { chunkerVersion?: string; reparseKey?: string },
  ): Promise<{ created: boolean }>;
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
    async submit(versionId, options = {}) {
      const chunkerVersion = options.chunkerVersion ?? CHUNKER_VERSION;
      if (resolveChunkerStrategy(chunkerVersion) === undefined) {
        throw new AppError("invalid_argument", 400, "chunker_version_invalid");
      }
      const result = await jobs.submit({
        queue: INDEX_QUEUE,
        jobType: INDEX_JOB_TYPE,
        idempotencyKey:
          options.reparseKey === undefined
            ? `index:${versionId}:${chunkerVersion}`
            : `index:${versionId}:${chunkerVersion}:${options.reparseKey}`,
        payload:
          chunkerVersion === CHUNKER_VERSION
            ? { versionId }
            : { versionId, chunkerVersion },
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
