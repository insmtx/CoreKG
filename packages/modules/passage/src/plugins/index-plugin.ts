import { ARTIFACTS, type EventEnvelope } from "@corekg/contracts";
import {
  AppError,
  createId,
  getRequestContext,
  withTransaction,
  type Db,
  type JobHandler,
  type JobQueue,
  type OutboxWriter,
  type PluginHandler,
  type PluginManifest,
  type PluginStepResult,
  type StepRequest,
} from "@corekg/framework";
import { z } from "zod";
import { INDEX_JOB_TYPE, INDEX_QUEUE } from "../application/index-enqueuer.js";
import type { PassageService } from "../application/passage-service.js";
import { CHUNKER_VERSION, CHUNKER_VERSION_IDS, type ChunkerVersionId } from "../domain/passage.js";

export const PASSAGE_INDEX_VERSION = "1.0.0";

export const passageIndexManifest: PluginManifest = {
  key: "passage.index",
  version: PASSAGE_INDEX_VERSION,
  kinds: ["index"],
  configSchema: z.strictObject({
    chunkerVersion: z.enum(CHUNKER_VERSION_IDS).default(CHUNKER_VERSION),
    modelProfileId: z.number().int().positive().optional(),
  }),
  inputs: [ARTIFACTS.ir],
  outputs: [ARTIFACTS.passages],
  supports: ["text"],
  stage: true,
  defaultEnabled: true,
};

export interface PassageIndexHandlerDeps {
  jobs: Pick<JobQueue, "submit">;
}

export function createPassageIndexHandler(deps: PassageIndexHandlerDeps): PluginHandler {
  return {
    async handle(step: StepRequest): Promise<PluginStepResult> {
      const versionId = versionIdOf(step.inputs);
      if (versionId === undefined) {
        throw new AppError("document_version_required", 400, "document_version_required");
      }
      const namespaceId = step.namespaceId;
      const config = passageIndexManifest.configSchema.parse(step.config ?? {}) as {
        chunkerVersion: ChunkerVersionId;
      };
      await deps.jobs.submit({
        queue: INDEX_QUEUE,
        jobType: INDEX_JOB_TYPE,
        orgId: step.orgId,
        namespaceId: namespaceId,
        idempotencyKey: `index:${step.runId}:${step.stepNo}:${step.attemptNo}`,
        payload: {
          versionId,
          ...(config.chunkerVersion === CHUNKER_VERSION
            ? {}
            : { chunkerVersion: config.chunkerVersion }),
          runId: step.runId,
          stepId: step.stepId,
          stepNo: step.stepNo,
          attemptNo: step.attemptNo,
        },
        maxAttempts: 5,
      });
      return { status: "accepted" };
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
      chunkerVersion?: string;
      runId?: string;
      stepId?: string;
      stepNo?: number;
      attemptNo?: number;
    };
    if (!Number.isInteger(payload.versionId)) {
      throw new Error("version_id_required");
    }
    const versionId = payload.versionId as number;
    let meta: StepMeta | undefined;
    try {
      meta = metaOf(payload);
      const chunkerVersion =
        typeof payload.chunkerVersion === "string" && payload.chunkerVersion !== ""
          ? payload.chunkerVersion
          : undefined;
      const built = await deps.service.buildVersion({
        versionId,
        actorId: Number.isInteger(payload.actorId) ? (payload.actorId as number) : 0,
        publish: meta === undefined,
        ...(meta === undefined ? {} : { runId: Number(meta.runId) }),
        ...(chunkerVersion === undefined || chunkerVersion === CHUNKER_VERSION
          ? {}
          : { chunkerVersion }),
      });
      if (meta !== undefined) {
        await appendEvent(deps, job, meta, "pipeline.step.completed", now, {
          artifacts: [
            {
              key: "passages",
              type: "corekg.passages",
              schema_version: "1.0",
              cardinality: "one",
              value: {
                version_id: String(versionId),
                passage_count: built.passageCount,
                chunk_count: built.chunkCount,
              },
            },
          ],
          plugin: "passage.index",
          plugin_version: PASSAGE_INDEX_VERSION,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Invalid meta can never succeed on retry, so it fails terminally at once.
      const invalidMeta = message === "invalid_pipeline_meta";
      const failureMeta = meta ?? (invalidMeta ? failureMetaOf(payload) : undefined);
      if (failureMeta !== undefined && (invalidMeta || job.attempts >= job.maxAttempts)) {
        await appendEvent(deps, job, failureMeta, "pipeline.step.failed", now, {
          error: message,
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
  attemptNo: number;
}

function metaOf(payload: {
  runId?: string;
  stepId?: string;
  stepNo?: number;
  attemptNo?: number;
}): StepMeta | undefined {
  const present =
    payload.runId !== undefined ||
    payload.stepId !== undefined ||
    payload.stepNo !== undefined ||
    payload.attemptNo !== undefined;
  if (!present) {
    return undefined;
  }
  if (
    typeof payload.runId !== "string" ||
    !Number.isInteger(Number(payload.runId)) ||
    Number(payload.runId) <= 0 ||
    typeof payload.stepId !== "string" ||
    payload.stepId === "" ||
    !Number.isInteger(payload.stepNo) ||
    (payload.stepNo as number) <= 0 ||
    !Number.isInteger(payload.attemptNo) ||
    (payload.attemptNo as number) <= 0
  ) {
    throw new Error("invalid_pipeline_meta");
  }
  return {
    runId: payload.runId,
    stepId: payload.stepId,
    stepNo: payload.stepNo as number,
    attemptNo: payload.attemptNo as number,
  };
}

/**
 * Best-effort meta for a terminal failure event when metaOf rejected the payload.
 * Without a usable run/step id no schema-valid event exists; the job throw and
 * dead-letter remain the backstop. Invalid step/attempt numbers fall back to 1.
 */
function failureMetaOf(payload: {
  runId?: string;
  stepId?: string;
  stepNo?: number;
  attemptNo?: number;
}): StepMeta | undefined {
  if (
    typeof payload.runId !== "string" ||
    !Number.isInteger(Number(payload.runId)) ||
    Number(payload.runId) <= 0 ||
    typeof payload.stepId !== "string" ||
    payload.stepId === ""
  ) {
    return undefined;
  }
  const positiveOrOne = (raw: unknown): number =>
    typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : 1;
  return {
    runId: payload.runId,
    stepId: payload.stepId,
    stepNo: positiveOrOne(payload.stepNo),
    attemptNo: positiveOrOne(payload.attemptNo),
  };
}

async function appendEvent(
  deps: IndexJobHandlerDeps,
  job: { orgId: number; namespaceId?: number },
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
      namespace_id: String(job.namespaceId),
      occurred_at: now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        run_id: meta.runId,
        step_id: meta.stepId,
        step_no: meta.stepNo,
        attempt_no: meta.attemptNo,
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
  const ir = record.ir;
  if (typeof ir === "object" && ir !== null) {
    const value = (ir as Record<string, unknown>).value;
    if (typeof value === "object" && value !== null) {
      const irValue = value as Record<string, unknown>;
      const fromIr = positiveInt(irValue.version_id ?? irValue.document_version_id);
      if (fromIr !== undefined) {
        return fromIr;
      }
    }
  }
  // Legacy flat inputs kept for callers that predate the artifact map.
  return positiveInt(record.document_version_id ?? record.version_id ?? record.versionId);
}

function positiveInt(raw: unknown): number | undefined {
  const parsed = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}
