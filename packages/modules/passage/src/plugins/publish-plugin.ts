import type { EventEnvelope } from "@corekg/contracts";
import {
  createId,
  getRequestContext,
  withTransaction,
  type Db,
  type OutboxWriter,
  type PluginHandler,
  type PluginManifest,
  type StepRequest,
} from "@corekg/framework";
import { z } from "zod";
import type { PassageService } from "../application/passage-service.js";

export const PASSAGE_PUBLISH_VERSION = "1.0.0";

export const passagePublishManifest: PluginManifest = {
  name: "passage.publish",
  version: PASSAGE_PUBLISH_VERSION,
  kind: "publisher",
  configSchema: z.object({}),
  inputs: ["passages"],
  outputs: ["published_version"],
  supports: ["text", "excel"],
};

export interface PassagePublishHandlerDeps {
  db: Db;
  outbox: OutboxWriter;
  service: Pick<PassageService, "publishVersion">;
  now?: () => Date;
}

export function createPassagePublishHandler(
  deps: PassagePublishHandlerDeps,
): PluginHandler {
  const now = deps.now ?? (() => new Date());
  return {
    async handle(step: StepRequest): Promise<void> {
      const versionId = versionIdOf(step.inputs);
      if (versionId === undefined) {
        await appendEvent(deps, step, "pipeline.step.failed", now, {
          error: "document_version_id_required",
          retryable: false,
        });
        return;
      }
      try {
        await deps.service.publishVersion({ versionId, actorId: actorIdOf(step) });
        await appendEvent(deps, step, "pipeline.step.completed", now, {
          plugin: "passage.publish",
          plugin_version: PASSAGE_PUBLISH_VERSION,
          outputs: { version_id: String(versionId) },
        });
      } catch (error) {
        await appendEvent(deps, step, "pipeline.step.failed", now, {
          error: error instanceof Error ? error.message : String(error),
          retryable: false,
        });
      }
    },
  };
}

function versionIdOf(inputs: unknown): number | undefined {
  if (typeof inputs !== "object" || inputs === null) {
    return undefined;
  }
  const record = inputs as Record<string, unknown>;
  const raw = record.document_version_id ?? record.version_id ?? record.versionId;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function actorIdOf(step: StepRequest): number {
  if (typeof step.inputs !== "object" || step.inputs === null) {
    return 0;
  }
  const parsed = Number((step.inputs as Record<string, unknown>).actor_id ?? 0);
  return Number.isInteger(parsed) ? parsed : 0;
}

async function appendEvent(
  deps: PassagePublishHandlerDeps,
  step: StepRequest,
  eventType: "pipeline.step.completed" | "pipeline.step.failed",
  now: () => Date,
  extra: Record<string, unknown>,
): Promise<void> {
  await withTransaction(deps.db, async (trx) => {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: "pipeline_step",
      aggregate_id: step.stepId,
      aggregate_version: 1,
      org_id: String(step.orgId),
      namespace_id: String(step.namespaceId ?? step.spaceId),
      space_id: String(step.spaceId ?? step.namespaceId),
      occurred_at: now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        run_id: step.runId,
        step_id: step.stepId,
        step_no: step.stepNo,
        ...extra,
      },
    };
    await deps.outbox.append(trx, event);
  });
}
