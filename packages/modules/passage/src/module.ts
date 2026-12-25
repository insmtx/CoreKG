import {
  PostgresJobQueue,
  PostgresOutboxWriter,
  allowAllPluginGate,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
  type ObjectStoragePort,
} from "@corekg/framework";
import type { ModelGatewayService } from "@corekg/model-gateway";
import { PassageService, embedBatchSizeFromEnv } from "./application/passage-service.js";
import {
  createPassageIndexEnqueuer,
  type PassageIndexEnqueuer,
} from "./application/index-enqueuer.js";
import { PassageIndexEvolutionService } from "./application/index-evolution-service.js";
import type { ChunkAclPort, DocumentIndexPort, EvidenceWriter } from "./application/ports.js";
import { PostgresPassageRepository } from "./infrastructure/postgres-passage.repository.js";
import { ElasticsearchIndexService } from "./application/elasticsearch-index-service.js";
import type { ElasticsearchIndexOptions } from "./application/elasticsearch-ports.js";
import { registerIndexRoutes } from "./interfaces/index.routes.js";

export interface PassageServiceDepsInput {
  db: Db;
  storage: ObjectStoragePort;
  documents: DocumentIndexPort;
  gateway: ModelGatewayService;
  evidence: EvidenceWriter;
  gate?: NamespacePluginGate;
  chunkAcl?: ChunkAclPort;
  env?: NodeJS.ProcessEnv;
}

export interface PassageServices {
  service: PassageService;
  enqueuer: PassageIndexEnqueuer;
  evolution: PassageIndexEvolutionService;
}

/** Builds the indexing service and its job enqueuer from a live database. */
export function createPassageServices(deps: PassageServiceDepsInput): PassageServices {
  const jobs = new PostgresJobQueue(deps.db);
  const repository = new PostgresPassageRepository(deps.db);
  const enqueuer = createPassageIndexEnqueuer(deps.db, { jobs });
  return {
    service: new PassageService({
      db: deps.db,
      storage: deps.storage,
      repository,
      outbox: new PostgresOutboxWriter(),
      documents: deps.documents,
      gateway: deps.gateway,
      evidence: deps.evidence,
      gate: deps.gate ?? allowAllPluginGate,
      ...(deps.chunkAcl === undefined ? {} : { chunkAcl: deps.chunkAcl }),
      embedBatchSize: embedBatchSizeFromEnv(deps.env),
    }),
    enqueuer,
    evolution: new PassageIndexEvolutionService({ repository, enqueuer }),
  };
}

type Resolvable<T> = T | ((db: Db) => T);

export interface PassageModuleDeps {
  storage: ObjectStoragePort;
  documents: Resolvable<DocumentIndexPort>;
  gateway: Resolvable<ModelGatewayService>;
  evidence: Resolvable<EvidenceWriter>;
  /** Namespace plugin gate for chunker strategies; defaults to allow-all. */
  gate?: Resolvable<NamespacePluginGate>;
  /** Resolves index-time chunk ACL columns; defaults to space-visible. */
  chunkAcl?: Resolvable<ChunkAclPort>;
  /** Optional Elasticsearch projection config; enables reconcile route when present. */
  elasticsearch?: Resolvable<Omit<ElasticsearchIndexOptions, "db"> | undefined>;
  /** Lets the composition root keep the built services (e.g. rollback wiring). */
  onServices?: (services: PassageServices) => void;
  /** Defaults to `INTERNAL_API_TOKEN`; without it the internal routes stay off. */
  token?: string;
  env?: NodeJS.ProcessEnv;
}

export function createPassageModule(deps: PassageModuleDeps): ModuleDefinition {
  return {
    name: "passage",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("passage module skipped: DATABASE_URL is not set");
        return;
      }
      const token = deps.token ?? (deps.env ?? process.env).INTERNAL_API_TOKEN ?? "";
      if (token === "") {
        context.logger.warn("passage routes skipped: INTERNAL_API_TOKEN is not set");
        return;
      }
      const services = createPassageServices({
        db: context.db,
        storage: deps.storage,
        documents: resolve(deps.documents, context.db),
        gateway: resolve(deps.gateway, context.db),
        evidence: resolve(deps.evidence, context.db),
        gate:
          deps.gate === undefined ? allowAllPluginGate : resolve(deps.gate, context.db),
        ...(deps.chunkAcl === undefined
          ? {}
          : { chunkAcl: resolve(deps.chunkAcl, context.db) }),
        env: deps.env ?? process.env,
      });
      deps.onServices?.(services);
      const elasticsearchConfig =
        deps.elasticsearch === undefined
          ? undefined
          : resolve(deps.elasticsearch, context.db);
      const elasticsearchService =
        elasticsearchConfig === undefined
          ? undefined
          : new ElasticsearchIndexService({
              db: context.db,
              ...elasticsearchConfig,
            });
      registerIndexRoutes(app, {
        ...services,
        token,
        ...(elasticsearchService === undefined
          ? {}
          : { elasticsearch: elasticsearchService }),
      });
      if (elasticsearchService !== undefined) {
        app.healthChecks.push(async () => {
          const last = elasticsearchService.lastReconcileStatus();
          return {
            search: {
              elasticsearch: {
                configured: true,
                ...(last === undefined ? {} : { last_reconcile: last }),
              },
            },
          };
        });
      }
    },
  };
}

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}
