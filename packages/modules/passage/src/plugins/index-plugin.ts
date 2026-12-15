import type { EventEnvelope } from "@corekg/contracts";
import {
  createId,
  getRequestContext,
  withTransaction,
  type Db,
  type JobHandler,
  type JobQueue,
  type OutboxWriter,
  type PluginHandler,
  type PluginManifest,
  type StepRequest,
} from "@corekg/framework";
import { z } from "zod";
import { INDEX_JOB_TYPE, INDEX_QUEUE } from "../application/index-enqueuer.js";
import type { PassageService } from "../application/passage-service.js";

export const PASSAGE_INDEX_VERSION = "1.0.0";

export const passageIndexManifest: PluginManifest = {
  name: "passage.index",
  version: PASSAGE_INDEX_VERSION,
  kind: "index",
  configSchema: z.object({
    chunkerVersion: z.string().min(1).default("v1"),
    modelProfileId: z.number().int().positive().optional(),
  }),
  inputs: ["ir_uri"],
  outputs: ["passages"],
  supports: ["text"],
};

export interface PassageIndexHandlerDeps {
  jobs: Pick<JobQueue, "submit">;
}

export function createPassageIndexHandler(deps: PassageIndexHandlerDeps): PluginHandler {
  return {
    async handle(step: StepRequest): Promise<void> {
      const versionId = versionIdOf(step.inputs);
      if (versionId === undefined) {
        throw new Error("document_version_id_required");
      }
      const namespaceId = step.namespaceId ?? step.spaceId;
      await deps.jobs.submit({
        queue: INDEX_QUEUE,
        jobType: INDEX_JOB_TYPE,
        orgId: step.orgId,
        namespaceId,
        spaceId: namespaceId,
        idempotencyKey: `index:${step.runId}:${step.stepNo}`,
        payload: {
          versionId,
          runId: step.runId,
          stepId: step.stepId,
          stepNo: step.stepNo,
        },
        maxAttempts: 5,
      });
    },
  };
}

export interface IndexJobHandlerDeps {
  db: Db;
  outbox: OutboxWriter;
  service: Pick<PassageService, "buildVersion">;
  now?: () => Date;
}

/** Completes the index step only on success; emits terminal failure on the last attempt. */
export function createIndexJobHandler(deps: IndexJobHandlerDeps): JobHandler {
  const now = deps.now ?? (() => new Date());
  return async (job) => {
    const payload = job.payload as {
      versionId?: number;
      actorId?: number;
      runId?: string;
      stepId?: string;
      stepNo?: number;
    };
    if (!Number.isInteger(payload.versionId)) {
      throw new Error("version_id_required");
    }
    const meta = metaOf(payload);
    const versionId = payload.versionId as number;
    try {
      await deps.service.buildVersion({
        versionId,
        actorId: Number.isInteger(payload.actorId) ? (payload.actorId as number) : 0,
        publish: meta === undefined,
      });
      if (meta !== undefined) {
        await appendEvent(deps, job, meta, "pipeline.step.completed", now, {
          plugin: "passage.index",
          plugin_version: PASSAGE_INDEX_VERSION,
          outputs: { version_id: String(versionId) },
        });
      }
    } catch (error) {
      if (meta !== undefined && job.attempts >= job.maxAttempts) {
        await appendEvent(deps, job, meta, "pipeline.step.failed", now, {
          error: error instanceof Error ? error.message : String(error),
          retryable: false,
        });
      }
      throw error;
    }
  };
}

interface StepMeta {
  runId: string;
  stepId: string;
  stepNo: number;
}

function metaOf(payload: { runId?: string; stepId?: string; stepNo?: number }): StepMeta | undefined {
  if (
    typeof payload.runId !== "string" ||
    payload.runId === "" ||
    typeof payload.stepId !== "string" ||
    payload.stepId === "" ||
    !Number.isInteger(payload.stepNo) ||
    (payload.stepNo as number) <= 0
  ) {
    return undefined;
  }
  return {
    runId: payload.runId,
    stepId: payload.stepId,
    stepNo: payload.stepNo as number,
  };
}

async function appendEvent(
  deps: IndexJobHandlerDeps,
  job: { orgId: number; namespaceId?: number; spaceId?: number },
  meta: StepMeta,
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
      aggregate_id: meta.stepId,
      aggregate_version: 1,
      org_id: String(job.orgId),
      namespace_id: String(job.namespaceId ?? job.spaceId),
      space_id: String(job.spaceId ?? job.namespaceId),
      occurred_at: now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        run_id: meta.runId,
        step_id: meta.stepId,
        step_no: meta.stepNo,
        ...extra,
      },
    };
    await deps.outbox.append(trx, event);
  });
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
