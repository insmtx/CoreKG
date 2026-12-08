import {
  type ConsumerRegistry,
  type Db,
  type JobHandler,
  PostgresOutboxWriter,
} from "@corekg/framework";
import { createDocumentIngest, createDocumentPublishHandler, PublishService, type PipelineStarter } from "@corekg/document";
import { createPassageEvidenceWriter } from "@corekg/evidence";
import { createExtractionRunner, EXTRACT_JOB_TYPE } from "@corekg/extraction";
import {
  createObjectStorage,
  createSourceConnectors,
  OpenAiCompatibleDriver,
} from "@corekg/integrations";
import { createModelGatewayServices } from "@corekg/model-gateway";
import {
  PARSE_EXCEL_JOB_TYPE,
  contentKindOf,
  createParseEnqueuer,
  createParserRouterHandler,
  createProcessingServices,
} from "@corekg/processing";
import { createPassageServices, createIndexJobHandler, createPassageIndexHandler, INDEX_JOB_TYPE, REEMBED_JOB_TYPE, registerPassageConsumers } from "@corekg/passage";
import {
  PipelineOrchestrator,
  PostgresPipelineRepository,
  ProfileService,
  createPipelineStarter,
} from "@corekg/pipeline";
import { createGraphDirectory, createOntologyReader } from "@corekg/semantic";
import { createSourceSyncService, SYNC_JOB_TYPE } from "@corekg/source";
import { createExcelParseHandler } from "./handlers/document-parse-excel.js";
import { buildPipelineRegistry, registerPipelineConsumers } from "./pipeline-assembly.js";
import { createStepVersionLookup } from "./pipeline-lookup.js";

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
  const pipelineEnabled =
    process.env.PIPELINE_ENABLED === "true" || process.env.PIPELINE_ENABLED === "1";
  const processing = createProcessingServices(db, { storage });
  // Lazy holder breaks the documents→passage→plugins cycle: source-sync reads it
  // only after every component below is built.
  const starterHolder: { start?: PipelineStarter["start"] } = {};
  const documents = createDocumentIngest({
    db,
    storage,
    parseQueue: createParseEnqueuer(db, { storage }),
    ...(pipelineEnabled
      ? { pipelineStarter: { start: (input) => starterHolder.start!(input) } }
      : {}),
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
  const lookup = createStepVersionLookup(db);
  const publishService = new PublishService({
    publisher: { publish: (input) => passage.service.publishVersion(input) },
  });
  const plugins = buildPipelineRegistry({
    parserRouter: createParserRouterHandler({
      lookup,
      parse: { enqueue: (input) => processing.parse.enqueue(input) },
      db,
    }),
    passageIndex: createPassageIndexHandler({ lookup, enqueuer: passage.enqueuer, db }),
    documentPublish: createDocumentPublishHandler({ lookup, publish: publishService, db }),
  });
  const orchestrator = new PipelineOrchestrator({
    db,
    repository: new PostgresPipelineRepository(db),
    outbox: new PostgresOutboxWriter(),
  });
  if (pipelineEnabled) {
    const profiles = new ProfileService({
      db,
      repository: new PostgresPipelineRepository(db),
      registry: plugins,
    });
    starterHolder.start = createPipelineStarter({
      db,
      profiles: () => profiles,
      contentKindOf,
      orchestrator: () => orchestrator,
      enqueue: (target) => createParseEnqueuer(target, { storage }),
    }).start;
  }

  const handlers: Record<string, JobHandler> = {
    [PARSE_EXCEL_JOB_TYPE]: createExcelParseHandler(db, storage),
    [SYNC_JOB_TYPE]: async (job) => {
      const payload = job.payload as { syncRecordId?: number };
      if (!Number.isInteger(payload.syncRecordId)) {
        throw new Error("sync_record_id_required");
      }
      await sync.run(payload.syncRecordId as number);
    },
    [INDEX_JOB_TYPE]: createIndexJobHandler({
      buildVersion: (input) => passage.service.buildVersion(input),
      db,
    }),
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
      registerPipelineConsumers({
        enabled: pipelineEnabled,
        consumers: registry,
        plugins,
        orchestrator,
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
