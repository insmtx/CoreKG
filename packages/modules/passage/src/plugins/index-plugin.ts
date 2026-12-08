import type { EventEnvelope } from "@corekg/contracts";
import {
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type OutboxWriter,
  type PluginHandler,
  type PluginManifest,
  type StepRequest,
} from "@corekg/framework";
import { z } from "zod";
import type { PassageIndexEnqueuer } from "../application/index-enqueuer.js";
import type { StepVersionLookup } from "../application/ports.js";

export interface PassageIndexDeps {
  lookup: StepVersionLookup;
  enqueuer: PassageIndexEnqueuer;
  db: Db;
  outbox?: OutboxWriter;
}

/** Indexes a parsed text version; the job reports `pipeline.step.completed` when it finishes. */
export const passageIndexManifest: PluginManifest = {
  name: "passage.index",
  version: "1.0.0",
  kind: "index",
  configSchema: z.object({
    chunkerVersion: z.string().optional(),
    modelProfileId: z.number().int().positive().optional(),
  }),
  inputs: ["ir"],
  outputs: ["passages"],
  supports: ["text"],
};

export function createPassageIndexHandler(deps: PassageIndexDeps): PluginHandler {
  return {
    async handle(step) {
      const version = await deps.lookup.versionForRun(step.runId);
      if (version === undefined) {
        await emitStepEvent(deps, step, "pipeline.step.failed", {
          run_id: String(step.runId),
          step_no: step.stepNo,
          error: "version_not_found",
          retryable: false,
        });
        return;
      }
      try {
        await deps.enqueuer.submitStep({
          versionId: version.versionId,
          runId: step.runId,
          stepId: step.stepId,
          stepNo: step.stepNo,
          orgId: version.orgId,
          spaceId: version.spaceId,
        });
      } catch (error) {
        // Terminal like a rejected step: throwing would make the dispatcher redeliver.
        await emitStepEvent(deps, step, "pipeline.step.failed", {
          run_id: String(step.runId),
          step_no: step.stepNo,
          error: messageOf(error),
          retryable: false,
        });
      }
    },
  };
}

async function emitStepEvent(
  deps: PassageIndexDeps,
  step: StepRequest,
  eventType: "pipeline.step.completed" | "pipeline.step.failed",
  payload: Record<string, unknown>,
): Promise<void> {
  const event: EventEnvelope = {
    event_id: createId(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: "pipeline_step",
    aggregate_id: String(step.stepId),
    aggregate_version: 1,
    org_id: String(step.orgId),
    space_id: String(step.spaceId),
    occurred_at: new Date().toISOString(),
    trace_id: createId(),
    payload,
  };
  const outbox = deps.outbox ?? new PostgresOutboxWriter();
  await withTransaction(deps.db, (trx) => outbox.append(trx, event));
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? "index_failed" : message;
}
