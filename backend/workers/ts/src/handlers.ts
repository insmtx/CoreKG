import {
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type ConsumerRegistry,
  type Db,
  type Job,
  type JobHandler,
  type OutboxWriter,
} from "@corekg/framework";
import { createDocumentIngest } from "@corekg/document";
import { createPassageEvidenceWriter } from "@corekg/evidence";
import { createExtractionRunner, EXTRACT_JOB_TYPE } from "@corekg/extraction";
import {
  createObjectStorage,
  createSourceConnectors,
  OpenAiCompatibleDriver,
} from "@corekg/integrations";
import { createModelGatewayServices } from "@corekg/model-gateway";
import { PARSE_EXCEL_JOB_TYPE, createParseEnqueuer } from "@corekg/processing";
import { createPassageServices, INDEX_JOB_TYPE, REEMBED_JOB_TYPE, registerPassageConsumers } from "@corekg/passage";
import { createGraphDirectory, createOntologyReader } from "@corekg/semantic";
import { createSourceSyncService, SYNC_JOB_TYPE } from "@corekg/source";
import { createExcelParseHandler } from "./handlers/document-parse-excel.js";

export interface WorkerComponents {
  handlers: Record<string, JobHandler>;
  /** Registers outbox consumers; called before the publisher starts. */
  registerConsumers(registry: ConsumerRegistry): void;
  start(): void;
  close(): Promise<void>;
}

/** Job handlers need the module db, so they are built after startup connects. */
export function createWorkerComponents(db: Db): WorkerComponents {
  const storage = createObjectStorage();
  const documents = createDocumentIngest({
    db,
    storage,
    parseQueue: createParseEnqueuer(db, { storage }),
  });
  const sync = createSourceSyncService(db, documents, createSourceConnectors());
  const gateway = createModelGatewayServices(db, {
    driver: new OpenAiCompatibleDriver(),
  });
  const passage = createPassageServices({
    db,
    storage,
    documents,
    gateway: gateway.gateway,
    evidence: createPassageEvidenceWriter(db),
  });
  const extraction = createExtractionRunner({
    db,
    gateway: gateway.gateway,
    directory: createGraphDirectory(db),
    ontology: createOntologyReader(db),
    evidence: createPassageEvidenceWriter(db),
  });

  const handlers: Record<string, JobHandler> = {
    [PARSE_EXCEL_JOB_TYPE]: createExcelParseHandler(db, storage),
    [SYNC_JOB_TYPE]: async (job) => {
      const payload = job.payload as { syncRecordId?: number };
      if (!Number.isInteger(payload.syncRecordId)) {
        throw new Error("sync_record_id_required");
      }
      await sync.run(payload.syncRecordId as number);
    },
    [INDEX_JOB_TYPE]: async (job) => {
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
        await passage.service.buildVersion({
          versionId: payload.versionId as number,
          publish: false,
        });
      } catch (error) {
        // Only the last attempt reports the step; earlier ones let the job retry.
        if (step !== undefined && job.attempts >= job.maxAttempts) {
          await appendStepEvent(db, step, "pipeline.step.failed", {
            run_id: String(step.runId),
            step_no: step.stepNo,
            error: messageOf(error),
            retryable: false,
          });
        }
        throw error;
      }
      if (step !== undefined) {
        await appendStepEvent(db, step, "pipeline.step.completed", {
          run_id: String(step.runId),
          step_no: step.stepNo,
          outputs: {},
        });
      }
    },
    [EXTRACT_JOB_TYPE]: async (job) => {
      const payload = job.payload as { runId?: number };
      if (!Number.isInteger(payload.runId)) {
        throw new Error("run_id_required");
      }
      await extraction.run(payload.runId as number);
    },
    [REEMBED_JOB_TYPE]: async (job) => {
      const payload = job.payload as { orgId?: number; profileId?: number };
      if (!Number.isInteger(payload.orgId) || !Number.isInteger(payload.profileId)) {
        throw new Error("org_id_and_profile_id_required");
      }
      // One batch may leave more candidates; stop when a pass embeds nothing
      // so permanently failed rows cannot spin the job.
      for (let pass = 0; pass < 20; pass += 1) {
        const result = await passage.service.reembed({
          orgId: payload.orgId as number,
          profileId: payload.profileId as number,
        });
        if (result.embedded === 0) {
          return;
        }
      }
    },
  };

  return {
    handlers,
    registerConsumers(registry) {
      registerPassageConsumers(registry, {
        enqueuer: passage.enqueuer,
        service: passage.service,
      });
    },
    start() {
      gateway.usage.start();
    },
    async close() {
      await gateway.usage.stop();
    },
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
  db: Db,
  step: IndexStepContext,
  eventType: "pipeline.step.completed" | "pipeline.step.failed",
  payload: Record<string, unknown>,
): Promise<void> {
  const outbox: OutboxWriter = new PostgresOutboxWriter();
  await withTransaction(db, (trx) =>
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
      trace_id: createId(),
      payload,
    }),
  );
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? "index_failed" : message;
}
