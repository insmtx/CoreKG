import {
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type Job,
  type JobHandler,
  type OutboxWriter,
} from "@corekg/framework";

export interface IndexJobHandlerDeps {
  buildVersion(input: { versionId: number; publish?: boolean }): Promise<unknown>;
  db: Db;
  outbox?: OutboxWriter;
}

/**
 * Builds the `document.index` job. Pipeline steps carry run/step coordinates and
 * report `pipeline.step.completed`; legacy jobs publish the version as before.
 */
export function createIndexJobHandler(deps: IndexJobHandlerDeps): JobHandler {
  return async (job) => {
    const payload = job.payload as {
      versionId?: number;
      runId?: number;
      stepId?: number;
      stepNo?: number;
    };
    if (!Number.isInteger(payload.versionId)) {
      throw new Error("version_id_required");
    }
    const step = indexStepOf(job, payload);
    try {
      await deps.buildVersion({
        versionId: payload.versionId as number,
        // Legacy jobs have no run/step coords and keep the old publish+index behavior.
        publish: step === undefined,
      });
    } catch (error) {
      // Only the last attempt reports the step; earlier ones let the job retry.
      if (step !== undefined && job.attempts >= job.maxAttempts) {
        await appendStepEvent(deps, job, step, "pipeline.step.failed", {
          run_id: String(step.runId),
          step_no: step.stepNo,
          error: messageOf(error),
          retryable: false,
        });
      }
      throw error;
    }
    if (step !== undefined) {
      await appendStepEvent(deps, job, step, "pipeline.step.completed", {
        run_id: String(step.runId),
        step_no: step.stepNo,
        outputs: {},
      });
    }
  };
}

interface IndexStepContext {
  runId: number;
  stepId: number;
  stepNo: number;
  orgId: number;
  spaceId: number;
}

/** Step coordinates ride on the job payload; absent for legacy `submit` jobs. */
function indexStepOf(
  job: Job,
  payload: { runId?: number; stepId?: number; stepNo?: number },
): IndexStepContext | undefined {
  if (
    !Number.isInteger(payload.runId) ||
    !Number.isInteger(payload.stepId) ||
    !Number.isInteger(payload.stepNo)
  ) {
    return undefined;
  }
  return {
    runId: payload.runId as number,
    stepId: payload.stepId as number,
    stepNo: payload.stepNo as number,
    orgId: job.orgId,
    spaceId: job.spaceId,
  };
}

// shortcut: the step event commits in its own transaction, after the index
// write; make it atomic when a lost step event must fail the pipeline.
async function appendStepEvent(
  deps: IndexJobHandlerDeps,
  job: Job,
  step: IndexStepContext,
  eventType: "pipeline.step.completed" | "pipeline.step.failed",
  payload: Record<string, unknown>,
): Promise<void> {
  const outbox = deps.outbox ?? new PostgresOutboxWriter();
  await withTransaction(deps.db, (trx) =>
    outbox.append(trx, {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: "pipeline_step",
      aggregate_id: String(step.stepId),
      aggregate_version: 1,
      org_id: String(step.orgId),
      space_id: String(step.spaceId),
      occurred_at: new Date().toISOString(),
      trace_id: job.traceId !== "" ? job.traceId : createId(),
      payload,
    }),
  );
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? "index_failed" : message;
}
