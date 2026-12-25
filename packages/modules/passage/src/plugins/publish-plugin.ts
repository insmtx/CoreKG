import { ARTIFACTS, type EventEnvelope } from "@corekg/contracts";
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
  key: "passage.publish",
  version: PASSAGE_PUBLISH_VERSION,
  kinds: ["publisher"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages],
  outputs: [ARTIFACTS.publishedVersion],
  supports: ["text"],
  stage: true,
  defaultEnabled: true,
};

export interface PassagePublishHandlerDeps {
  db: Db;
  outbox: OutboxWriter;
  service: Pick<PassageService, "publishVersion">;
  now?: () => Date;
}

export interface PublisherHandlerMeta {
  plugin: string;
  pluginVersion: string;
}

export function createPassagePublishHandler(
  deps: PassagePublishHandlerDeps,
): PluginHandler {
  return createPublisherHandler(deps, {
    plugin: "passage.publish",
    pluginVersion: PASSAGE_PUBLISH_VERSION,
  });
}

/** Shared version-publish handler; the manifest decides which plugin key it runs under. */
export function createPublisherHandler(
  deps: PassagePublishHandlerDeps,
  metadata: PublisherHandlerMeta,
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
          plugin: metadata.plugin,
          plugin_version: metadata.pluginVersion,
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
      namespace_id: String(step.namespaceId),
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
