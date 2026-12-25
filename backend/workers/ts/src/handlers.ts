import {
  ConsumerRegistry,
  PostgresJobQueue,
  PostgresOutboxWriter,
  createPluginCatalog,
  createPluginRegistry,
  type Db,
  type JobHandler,
  type NamespacePluginGate,
  type PluginCatalog,
  type PluginRegistry,
} from "@corekg/framework";
import { createNamespacePluginGate } from "@corekg/plugin";
import { createDocumentIngest, documentManifests } from "@corekg/document";
import { createPassageEvidenceWriter } from "@corekg/evidence";
import { createChunkAclResolver } from "@corekg/permission";
import {
  createExtractionEnqueuer,
  createExtractionRunner,
  EXTRACT_JOB_TYPE,
  ExtractionService,
  PostgresExtractionRepository,
  registerExtractionConsumers,
} from "@corekg/extraction";
import {
  createElasticsearchClient,
  createObjectStorage,
  createSourceConnectors,
  OpenAiCompatibleDriver,
  resolveElasticsearchConfig,
} from "@corekg/integrations";
import { createModelGatewayServices } from "@corekg/model-gateway";
import {
  createPipelineRuntime,
  pipelineEnabled,
  registerPipelineDispatcher,
  type PipelineStarter,
} from "@corekg/pipeline";
import {
  PARSE_DOCUMENT_JOB_TYPE,
  PARSE_EXCEL_JOB_TYPE,
  PostgresProcessingRepository,
  createLibreOfficeConverter,
  createParseEnqueuer,
  createParserRouterHandler,
  parserPluginManifests,
  parserRouterManifest,
} from "@corekg/processing";
import {
  INDEX_JOB_TYPE,
  REEMBED_JOB_TYPE,
  SEARCH_PROJECTION_JOB_TYPE,
  SEARCH_RECONCILE_JOB_TYPE,
  ElasticsearchIndexService,
  createElasticsearchReconcileJobHandler,
  createElasticsearchSyncJobHandler,
  createExcelPublishHandler,
  createIndexJobHandler,
  createPassageIndexHandler,
  createPassagePublishHandler,
  createPassageServices,
  excelPublishManifest,
  passageIndexManifest,
  passagePublishManifest,
  registerElasticsearchConsumers,
  registerPassageConsumers,
} from "@corekg/passage";
import {
  createGraphDirectory,
  createOntologyReader,
  semanticGraphManifest,
} from "@corekg/semantic";
import {
  asDatabaseConnector,
  createSourceSyncService,
  DatabaseConnectionService,
  effectiveSourceConfig,
  PostgresDatabaseConnectionRepository,
  sourceManifests,
  SYNC_JOB_TYPE,
} from "@corekg/source";
import { PostgresAgentRepository } from "@corekg/chat";
import {
  MEMORY_COMPACTION_JOB_TYPE,
  MEMORY_EXTRACT_JOB_TYPE,
  MEMORY_REEMBED_JOB_TYPE,
  MemoryCompactionService,
  MemoryEmbeddingService,
  MemoryExtractionService,
  MemoryWriteService,
  PostgresMemoryRepository,
  PostgresMemoryVectorRepository,
  createMemoryCompactionHandler,
  createMemoryEmbeddingGateway,
  createMemoryExtractHandler,
  createMemoryReembedHandler,
} from "@corekg/memory";
import {
  elasticsearchRetrieverManifest,
  retrievalLexiconManifest,
} from "@corekg/retrieval";
import { CatalogService, PostgresCatalogRepository } from "@corekg/catalog";
import {
  CleanupService,
  PostgresStorageRepository,
  STORAGE_CLEANUP_JOB_TYPE,
  createStorageCleanupHandler,
} from "@corekg/storage";
import { createDocumentParseHandler } from "./handlers/document-parse-document.js";
import { createExcelParseHandler } from "./handlers/document-parse-excel.js";

export interface WorkerComponents {
  handlers: Record<string, JobHandler>;
  catalog: PluginCatalog;
  plugins: PluginRegistry;
  /** Per-namespace plugin enable/disable checks for job handlers. */
  gate: NamespacePluginGate;
  pipelineEnabled: boolean;
  /** Present only when pipeline mode is on and document ingest uses it. */
  pipelineStarter?: PipelineStarter;
  /** Registers outbox consumers; called before the publisher starts. */
  registerConsumers(registry: ConsumerRegistry): void;
  start(): void;
  close(): Promise<void>;
}

/** Job handlers need the module db, so they are built after startup connects. */
export function createWorkerComponents(
  db: Db,
  env: NodeJS.ProcessEnv = process.env,
): WorkerComponents {
  const enabled = pipelineEnabled(env);
  const storage = createObjectStorage();
  const outbox = new PostgresOutboxWriter();
  const catalog = createPluginCatalog([
    parserRouterManifest,
    ...parserPluginManifests,
    passageIndexManifest,
    passagePublishManifest,
    excelPublishManifest,
    ...sourceManifests,
    ...documentManifests,
    retrievalLexiconManifest,
    elasticsearchRetrieverManifest,
    semanticGraphManifest,
  ]);
  const plugins = createPluginRegistry();
  const gate = createNamespacePluginGate({ db, catalog });
  const pipeline = createPipelineRuntime({ db, catalog, gate });
  const pipelineStarter = enabled ? pipeline.starter : undefined;
  const parseQueue = createParseEnqueuer(db, { storage, parserCatalog: catalog });
  const documents = createDocumentIngest({
    db,
    storage,
    parseQueue,
    ...(pipelineStarter === undefined ? {} : { pipelineStarter }),
    gate,
  });
  const connectors = createSourceConnectors();
  const databaseConnector = asDatabaseConnector(connectors.get("database"));
  const connections =
    databaseConnector === undefined
      ? undefined
      : new DatabaseConnectionService({
          db,
          repository: new PostgresDatabaseConnectionRepository(db),
          connector: databaseConnector,
        });
  const sync = createSourceSyncService(
    db,
    documents,
    connectors,
    gate,
    connections === undefined
      ? undefined
      : (source) => effectiveSourceConfig(source, connections),
  );
  const gateway = createModelGatewayServices(db, {
    driver: new OpenAiCompatibleDriver(),
  });
  const passage = createPassageServices({
    db,
    storage,
    documents,
    gateway: gateway.gateway,
    evidence: createPassageEvidenceWriter(db),
    gate,
    chunkAcl: createChunkAclResolver(db),
    env,
  });
  const elasticsearchConfig = resolveElasticsearchConfig(env);
  const elasticsearchClient = createElasticsearchClient(env);
  const elasticsearchService =
    elasticsearchConfig === undefined || elasticsearchClient === undefined
      ? undefined
      : new ElasticsearchIndexService({
          db,
          client: elasticsearchClient,
          index: elasticsearchConfig.index,
          refresh: elasticsearchConfig.refresh,
        });
  const graphDirectory = createGraphDirectory(db);
  const extractionRepository = new PostgresExtractionRepository(db);
  const extractionService = new ExtractionService(
    extractionRepository,
    graphDirectory,
    createExtractionEnqueuer(db),
  );
  const extraction = createExtractionRunner({
    db,
    repository: extractionRepository,
    gateway: gateway.gateway,
    directory: graphDirectory,
    ontology: createOntologyReader(db),
    evidence: createPassageEvidenceWriter(db),
  });

  plugins.register(
    parserRouterManifest,
    createParserRouterHandler({
      db,
      outbox,
      repository: new PostgresProcessingRepository(db),
      catalog,
      gate,
      enqueue: (input) => parseQueue.enqueue(input),
    }),
  );
  plugins.register(
    passageIndexManifest,
    createPassageIndexHandler({ jobs: new PostgresJobQueue(db) }),
  );
  plugins.register(
    passagePublishManifest,
    createPassagePublishHandler({ db, outbox, service: passage.service }),
  );
  plugins.register(
    excelPublishManifest,
    createExcelPublishHandler({ db, outbox, service: passage.service }),
  );

  // Memory auto-extraction (design §10.2.4): jobs are only enqueued after an
  // authorized chat turn, and the worker runs the internal system path, so the
  // write service trusts the queue and allows the routed namespace.
  const catalogService = new CatalogService({ db, repository: new PostgresCatalogRepository(db) });
  const memoryRepository = new PostgresMemoryRepository(db);
  // memory_reembed job (design §10.3): the same gateway instance builds the
  // vector projection for a given embedding profile.
  const memoryEmbedding = new MemoryEmbeddingService({
    gateway: createMemoryEmbeddingGateway(gateway.gateway),
    repository: new PostgresMemoryVectorRepository(db),
  });
  const memoryWrite = new MemoryWriteService({
    db,
    repository: memoryRepository,
    namespaceAccess: { require: async () => true },
    agentDirectory: new PostgresAgentRepository(db),
    catalog: catalogService,
    // Post-commit projection like the backend; failures degrade silently (no logger).
    embedding: memoryEmbedding,
  });
  const memoryExtraction = new MemoryExtractionService({
    writeService: memoryWrite,
    agentDirectory: new PostgresAgentRepository(db),
  });

  const officeConverter = createLibreOfficeConverter({ env });
  const handlers: Record<string, JobHandler> = {
    [PARSE_DOCUMENT_JOB_TYPE]: createDocumentParseHandler(db, storage, { officeConverter }),
    [PARSE_EXCEL_JOB_TYPE]: createExcelParseHandler(db, storage, { officeConverter }),
    [SYNC_JOB_TYPE]: async (job) => {
      const payload = job.payload as { syncRecordId?: number };
      if (!Number.isInteger(payload.syncRecordId)) {
        throw new Error("sync_record_id_required");
      }
      await sync.run(payload.syncRecordId as number);
    },
    [INDEX_JOB_TYPE]: createIndexJobHandler({
      db,
      outbox,
      service: passage.service,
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
    [STORAGE_CLEANUP_JOB_TYPE]: createStorageCleanupHandler({
      cleanup: new CleanupService({
        db,
        repository: new PostgresStorageRepository(db),
        storage,
        catalog: catalogService,
      }),
    }),
    [MEMORY_EXTRACT_JOB_TYPE]: createMemoryExtractHandler({ service: memoryExtraction }),
    [MEMORY_REEMBED_JOB_TYPE]: createMemoryReembedHandler({ service: memoryEmbedding }),
    ...(elasticsearchService === undefined
      ? {}
      : {
          [SEARCH_PROJECTION_JOB_TYPE]: createElasticsearchSyncJobHandler({
            service: elasticsearchService,
          }),
          [SEARCH_RECONCILE_JOB_TYPE]: createElasticsearchReconcileJobHandler({
            service: elasticsearchService,
          }),
          // Reconcile and projection can also be triggered by the queue below.
        }),
    [MEMORY_COMPACTION_JOB_TYPE]: createMemoryCompactionHandler({
      service: new MemoryCompactionService({
        db,
        repository: memoryRepository,
        catalog: catalogService,
      }),
    }),
  };

  return {
    handlers,
    catalog,
    plugins,
    gate,
    pipelineEnabled: enabled,
    ...(pipelineStarter === undefined ? {} : { pipelineStarter }),
    registerConsumers(registry) {
      registerPassageConsumers(registry, {
        enqueuer: passage.enqueuer,
        service: passage.service,
        pipelineEnabled: enabled,
      });
      registerExtractionConsumers(registry, { trigger: extractionService, gate });
      if (elasticsearchService !== undefined) {
        registerElasticsearchConsumers(registry, { jobs: new PostgresJobQueue(db) });
      }
      if (!enabled) {
        return;
      }
      registerPipelineDispatcher(registry, plugins, {
        db,
        repository: pipeline.repository,
        outbox,
        gate,
      });
      registry.register("pipeline.step.completed", "pipeline-orchestrator", async (event) => {
        const payload = event.payload as {
          run_id?: string;
          step_id?: string;
          step_no?: number;
          outputs?: unknown;
        };
        await pipeline.orchestrator.handleCompleted({
          run_id: String(payload.run_id ?? ""),
          step_id: String(payload.step_id ?? ""),
          step_no: Number(payload.step_no),
          outputs: payload.outputs,
        });
      });
      registry.register("pipeline.step.failed", "pipeline-orchestrator", async (event) => {
        const payload = event.payload as {
          run_id?: string;
          step_id?: string;
          step_no?: number;
          error?: string;
        };
        await pipeline.orchestrator.handleFailed({
          run_id: String(payload.run_id ?? ""),
          step_id: String(payload.step_id ?? ""),
          step_no: Number(payload.step_no),
          error: String(payload.error ?? ""),
        });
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
