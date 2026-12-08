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
import type { PublishService } from "../application/publish-service.js";
import type { StepVersionLookup } from "../application/ports.js";

export interface DocumentPublishDeps {
  lookup: StepVersionLookup;
  publish: PublishService;
  db: Db;
  outbox?: OutboxWriter;
}

/** Switches the version current; `passage.created` comes from passage's `publishVersion`. */
export const documentPublishManifest: PluginManifest = {
  name: "document.publish",
  version: "1.0.0",
  kind: "publisher",
  configSchema: z.object({}),
  inputs: ["passages"],
  outputs: [],
  supports: ["text", "excel"],
};

export function createDocumentPublishHandler(deps: DocumentPublishDeps): PluginHandler {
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
        await deps.publish.publish({ versionId: version.versionId });
      } catch (error) {
        // A failed publish lands in the version's status; redelivery cannot fix it.
        await emitStepEvent(deps, step, "pipeline.step.failed", {
          run_id: String(step.runId),
          step_no: step.stepNo,
          error: messageOf(error),
          retryable: false,
        });
        return;
      }
      // shortcut: step.completed commits in its own transaction after the publish,
      // not with it; make it one transaction when a missing step event must not
      // lose a successful publish.
      await emitStepEvent(deps, step, "pipeline.step.completed", {
        run_id: String(step.runId),
        step_no: step.stepNo,
        outputs: {},
      });
    },
  };
}

async function emitStepEvent(
  deps: DocumentPublishDeps,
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
  return message === "" ? "publish_failed" : message;
}
