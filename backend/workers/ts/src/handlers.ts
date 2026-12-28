import {
  AppError,
  ConsumerRegistry,
  ExternalOperationService,
  PostgresJobQueue,
  PostgresOutboxWriter,
  createPluginCatalog,
  createPluginRegistry,
  recordGraphIndexVerify,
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
  createModelProfileDirectory,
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
  registerPipelineDispatcher,
  type PipelineOrchestrator,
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
  createExtractionCandidateValidator,
  createGraphDirectory,
  createGraphIndexEnqueuer,
  createOntologyReader,
  createResolutionEnqueuer,
  createResolutionGeneration,
  GRAPH_INDEX_JOB_TYPE,
  GRAPH_INDEX_VERIFY_JOB_TYPE,
  GRAPH_INDEX_VERIFY_QUEUE,
  GRAPH_SEARCH_KINDS,
  GraphIndexService,
  GraphIndexVerifyService,
  PostgresEntityRepository,
  PostgresEventRepository,
  PostgresFactRepository,
  PostgresGraphSearchRepository,
  PostgresRelationRepository,
  PostgresResolutionMatchData,
  registerGraphIndexConsumers,
  registerResolutionConsumers,
  RESOLVE_JOB_TYPE,
  semanticGraphManifest,
  type GraphSearchKind,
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
  pipelineStarter: PipelineStarter;
  orchestrator: PipelineOrchestrator;
  externalOperations: ExternalOperationService;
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
  const externalOperations = new ExternalOperationService({ db });
  const pipeline = createPipelineRuntime({ db, catalog, externalOperations });
  const pipelineStarter = pipeline.starter;
  const parseQueue = createParseEnqueuer(db, { storage, parserCatalog: catalog });
  const documents = createDocumentIngest({
    db,
    storage,
    pipelineStarter,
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
    chunkAcl: createChunkAclResolver(db),
    externalOperations,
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
    {
      ontology: createOntologyReader(db),
      modelProfiles: createModelProfileDirectory(gateway.repository),
      warn: (message) => {
        console.warn(message);
      },
    },
  );
  const extraction = createExtractionRunner({
    db,
    repository: extractionRepository,
    gateway: gateway.gateway,
    directory: graphDirectory,
    ontology: createOntologyReader(db),
    evidence: createPassageEvidenceWriter(db),
    gate,
    validator: createExtractionCandidateValidator(db),
  });
  // Resolution async stage (design §6.2 layers 4-6); the same gateway serves
  // the LLM judgment under the existing `extraction` scene. The embedding
  // lookup verifies vectors against authoritative entity content.
  const graphVectors = new PostgresGraphSearchRepository(db);
  const resolutionGeneration = createResolutionGeneration(db, {
    llm: { gateway: gateway.gateway, profiles: gateway.gateway },
    embeddings: graphVectors,
    enqueuer: createResolutionEnqueuer(db),
  });
  // Derived graph vector index (task 3.3 generalizes stage 1 task 1.5 to all
  // four kinds); the gateway is already the structural embedding source.
  const graphRepos = {
    entities: new PostgresEntityRepository(db),
    relations: new PostgresRelationRepository(db),
    facts: new PostgresFactRepository(db),
    events: new PostgresEventRepository(db),
  };
  const graphIndexEnqueuer = createGraphIndexEnqueuer(db);
  const graphIndex = new GraphIndexService({
    ...graphRepos,
    vectors: graphVectors,
    embeddings: gateway.gateway,
  });
  const graphIndexVerify = new GraphIndexVerifyService({
    repos: graphRepos,
    vectors: graphVectors,
    embeddings: gateway.gateway,
    enqueue: graphIndexEnqueuer,
  });
  const graphJobs = new PostgresJobQueue(db);

  plugins.register(
    parserRouterManifest,
    createParserRouterHandler({
      repository: new PostgresProcessingRepository(db),
      catalog,
      enqueue: (input) => parseQueue.enqueue(input),
    }),
  );
  plugins.register(
    passageIndexManifest,
    createPassageIndexHandler({ jobs: new PostgresJobQueue(db) }),
  );
  plugins.register(
    passagePublishManifest,
    createPassagePublishHandler({ service: passage.service }),
  );
  plugins.register(
    excelPublishManifest,
    createExcelPublishHandler({ service: passage.service }),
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
    [PARSE_DOCUMENT_JOB_TYPE]: createDocumentParseHandler(db, storage, {
      officeConverter,
      externalOperations,
    }),
    [PARSE_EXCEL_JOB_TYPE]: createExcelParseHandler(db, storage, {
      officeConverter,
      externalOperations,
    }),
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
      const payload = job.payload as {
        runId?: number;
        blockIndex?: number;
        inputHash?: string;
        attempt?: number;
      };
      if (!Number.isInteger(payload.runId)) {
        throw new Error("run_id_required");
      }
      // Legacy whole-run payload keeps working for runs created before blocks.
      if (payload.blockIndex === undefined) {
        await extraction.run(payload.runId as number);
        return;
      }
      if (
        !Number.isInteger(payload.blockIndex) ||
        typeof payload.inputHash !== "string" ||
        !Number.isInteger(payload.attempt)
      ) {
        throw new Error("block_payload_required");
      }
      await extraction.runBlock(payload.runId as number, payload.blockIndex, {
        inputHash: payload.inputHash,
        attempt: payload.attempt as number,
      });
    },
    [RESOLVE_JOB_TYPE]: async (job) => {
      const payload = job.payload as { graphId?: number; entityId?: number };
      if (!Number.isInteger(payload.graphId) || !Number.isInteger(payload.entityId)) {
        throw new Error("graph_id_and_entity_id_required");
      }
      if (!Number.isInteger(job.orgId) || job.orgId <= 0 || !Number.isInteger(job.namespaceId) || job.namespaceId <= 0) {
        throw new Error("org_id_and_namespace_id_required");
      }
      try {
        await resolutionGeneration.runAsync({
          orgId: job.orgId,
          namespaceId: job.namespaceId,
          graphId: payload.graphId as number,
          entityId: payload.entityId as number,
        });
      } catch (error) {
        // A deleted/mis-owned graph is permanent; retrying cannot fix it.
        if (error instanceof AppError && error.code === "not_found") return;
        throw error;
      }
    },
    [GRAPH_INDEX_JOB_TYPE]: async (job) => {
      const payload = job.payload as {
        targetType?: string;
        targetId?: number;
        version?: number;
        entityId?: number;
      };
      if (!Number.isInteger(job.orgId) || job.orgId <= 0 || !Number.isInteger(job.namespaceId) || job.namespaceId <= 0) {
        throw new Error("org_id_and_namespace_id_required");
      }
      // Legacy entity-only payload keeps working for jobs enqueued before task 3.3.
      // A missing target is a permanent no-op: indexTarget removes any stale
      // projection and resolves, so retries are never burned on it.
      if (payload.targetType === undefined) {
        if (!Number.isInteger(payload.entityId)) {
          throw new Error("entity_id_required");
        }
        await graphIndex.indexEntity({
          orgId: job.orgId,
          namespaceId: job.namespaceId,
          entityId: payload.entityId as number,
        });
        return;
      }
      if (!GRAPH_SEARCH_KINDS.includes(payload.targetType as GraphSearchKind)) {
        throw new Error("target_type_invalid");
      }
      if (!Number.isInteger(payload.targetId)) {
        throw new Error("target_id_required");
      }
      await graphIndex.indexTarget({
        orgId: job.orgId,
        namespaceId: job.namespaceId,
        targetType: payload.targetType as GraphSearchKind,
        targetId: payload.targetId as number,
      });
    },
    [GRAPH_INDEX_VERIFY_JOB_TYPE]: async (job) => {
      const payload = job.payload as {
        orgId?: number;
        namespaceId?: number;
        cursor?: string;
        batchSize?: number;
        scanId?: string;
      };
      // Each scan owns a generation id: continuations dedupe within the scan,
      // but a later periodic root (new publicId) must progress past the batch
      // boundaries where earlier scans' continuation jobs already succeeded.
      const scanId =
        typeof payload.scanId === "string" && payload.scanId !== ""
          ? payload.scanId
          : job.publicId;
      const started = Date.now();
      try {
        const summary = await graphIndexVerify.verify({
          ...(Number.isInteger(payload.orgId) && (payload.orgId as number) > 0
            ? { orgId: payload.orgId as number }
            : {}),
          ...(Number.isInteger(payload.namespaceId) && (payload.namespaceId as number) > 0
            ? { namespaceId: payload.namespaceId as number }
            : {}),
          ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
          ...(Number.isInteger(payload.batchSize) ? { batchSize: payload.batchSize as number } : {}),
        });
        recordGraphIndexVerify({
          scanned: summary.scanned,
          stale: summary.stale,
          missing: summary.missing,
          orphan: summary.orphan,
          repaired: summary.repaired,
          durationMs: Date.now() - started,
          ok: true,
        });
        if (summary.nextCursor !== null) {
          // A full batch continues at the same keyset position; scanId + cursor
          // in the idempotency key dedupe retries without blocking later scans.
          const orgId = Number.isInteger(payload.orgId) ? (payload.orgId as number) : 0;
          const namespaceId = Number.isInteger(payload.namespaceId) ? (payload.namespaceId as number) : 0;
          await graphJobs.submit({
            queue: GRAPH_INDEX_VERIFY_QUEUE,
            jobType: GRAPH_INDEX_VERIFY_JOB_TYPE,
            orgId,
            namespaceId,
            payload: { ...payload, scanId, cursor: summary.nextCursor },
            idempotencyKey: `graph-index-verify:${orgId}:${namespaceId}:${scanId}:${summary.nextCursor}`,
            maxAttempts: 3,
          });
        }
      } catch (error) {
        recordGraphIndexVerify({
          scanned: 0,
          stale: 0,
          missing: 0,
          orphan: 0,
          repaired: 0,
          durationMs: Date.now() - started,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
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
    pipelineStarter,
    orchestrator: pipeline.orchestrator,
    externalOperations,
    registerConsumers(registry) {
      registerPassageConsumers(registry, { service: passage.service });
      registerExtractionConsumers(registry, { trigger: extractionService, gate });
      registerResolutionConsumers(registry, { trigger: resolutionGeneration, gate });
      registerGraphIndexConsumers(registry, {
        enqueue: graphIndexEnqueuer,
        relations: new PostgresResolutionMatchData(db),
        gate,
      });
      if (elasticsearchService !== undefined) {
        registerElasticsearchConsumers(registry, { jobs: new PostgresJobQueue(db) });
      }
      registerPipelineDispatcher(registry, plugins, {
        db,
        repository: pipeline.repository,
        outbox,
      });
      registry.register("pipeline.step.completed", "pipeline-orchestrator", async (event) => {
        const payload = event.payload as {
          run_id?: string;
          step_id?: string;
          step_no?: number;
          attempt_no?: number;
          artifacts?: unknown;
        };
        const stepNo = Number(payload.step_no);
        if (!Number.isInteger(stepNo) || stepNo <= 0) {
          return;
        }
        await pipeline.orchestrator.handleCompleted({
          run_id: String(payload.run_id ?? ""),
          step_id: String(payload.step_id ?? ""),
          step_no: stepNo,
          attempt_no: payload.attempt_no,
          artifacts: payload.artifacts,
        });
      });
      registry.register("pipeline.step.failed", "pipeline-orchestrator", async (event) => {
        const payload = event.payload as {
          run_id?: string;
          step_id?: string;
          step_no?: number;
          attempt_no?: number;
          error?: string;
        };
        const stepNo = Number(payload.step_no);
        if (!Number.isInteger(stepNo) || stepNo <= 0) {
          return;
        }
        await pipeline.orchestrator.handleFailed({
          run_id: String(payload.run_id ?? ""),
          step_id: String(payload.step_id ?? ""),
          step_no: stepNo,
          attempt_no: payload.attempt_no,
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
