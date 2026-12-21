import type { Db, ModuleDefinition } from "@corekg/framework";
import type { CatalogServicePort } from "@corekg/catalog";
import type { Authorizer, SensitivityGate } from "@corekg/permission";
import type { MemoryRecallPort } from "@corekg/memory";
import type { QuerySourcePort } from "./domain/query.js";
import type { FileServicePort } from "./application/ports.js";
import { QuerySourceService } from "./application/query-source-service.js";
import { QuerySourceRegistry } from "./application/query-source-registry.js";
import { QueryExecutionService } from "./application/query-execution-service.js";
import { QueryResultService } from "./application/query-result-service.js";
import { PostgresQueryRepository } from "./infrastructure/postgres-query.repository.js";
import { InternalKnowledgeSource, type RetrievalPort } from "./infrastructure/adapters/internal-knowledge-source.js";
import { InternalMemorySource } from "./infrastructure/adapters/internal-memory-source.js";
import { DatabaseSource, type DatabaseSourceDeps } from "./infrastructure/adapters/database-source.js";
import { ObjectFilesSource, type FileListPort } from "./infrastructure/adapters/object-files-source.js";
import { SaasApiSource, type SaasApiSourceDeps } from "./infrastructure/adapters/saas-api-source.js";
import { PluginSource, type PluginSourceDeps } from "./infrastructure/adapters/plugin-source.js";
import {
  registerQueryRoutes,
  type QueryAgentDirectory,
  type QueryAuthenticator,
  type QuerySpacesLike,
} from "./interfaces/query.routes.js";

type Resolvable<T> = T | ((db: Db) => T);

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export interface QueryModuleDeps {
  authenticator: Resolvable<QueryAuthenticator>;
  spaces: Resolvable<QuerySpacesLike>;
  authorizer: Resolvable<Authorizer>;
  /** QueryResultService re-checks the sensitivity of an explicit save (R7). */
  sensitivity: Resolvable<SensitivityGate>;
  agentDirectory: Resolvable<QueryAgentDirectory>;
  /** Backend resolves this lazily from the storage module services. */
  files: Resolvable<FileServicePort>;
  /** Optional; without it sources skip catalog assets and saves answer asset_id null. */
  catalog?: Resolvable<CatalogServicePort>;
  /**
   * QuerySourcePort adapters to register into the registry. Task 5 ships the
   * wiring only; Tasks 6-8 inject the internal/database/object/saas/plugin
   * adapters through this list.
   */
  adapters?: readonly QuerySourcePort[];
  /** Injecting the retrieval service registers the internal_knowledge source (R11). */
  retrieval?: Resolvable<RetrievalPort>;
  /** Injecting the memory recall port registers the internal_memory source (R11). */
  memory?: Resolvable<Pick<MemoryRecallPort, "recall">>;
  /** Injecting this registers the database_connection and olap sources (R10). */
  database?: Resolvable<DatabaseSourceDeps>;
  /** Injecting the file list port registers the object_files source (R10). */
  objectFiles?: Resolvable<FileListPort>;
  /** Injecting this registers the saas_api source; {} uses env + global fetch (R9). */
  saas?: Resolvable<SaasApiSourceDeps>;
  /** Injecting the plugin directory/invoker registers the plugin source (R9). */
  plugin?: Resolvable<PluginSourceDeps>;
}

export function createQueryModule(deps: QueryModuleDeps): ModuleDefinition {
  return {
    name: "query",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("query module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const repository = new PostgresQueryRepository(db);
      const sensitivity = resolve(deps.sensitivity, db);
      const registry = new QuerySourceRegistry();
      if (deps.retrieval !== undefined) {
        registry.register(new InternalKnowledgeSource({ retrieval: resolve(deps.retrieval, db) }));
      }
      if (deps.memory !== undefined) {
        registry.register(new InternalMemorySource({ recall: resolve(deps.memory, db) }));
      }
      if (deps.database !== undefined) {
        const database = resolve(deps.database, db);
        registry.register(new DatabaseSource("database_connection", database));
        registry.register(new DatabaseSource("olap", database));
      }
      if (deps.objectFiles !== undefined) {
        registry.register(
          new ObjectFilesSource({
            files: resolve(deps.objectFiles, db),
            sensitivity,
          }),
        );
      }
      if (deps.saas !== undefined) {
        registry.register(new SaasApiSource(resolve(deps.saas, db)));
      }
      if (deps.plugin !== undefined) {
        registry.register(new PluginSource(resolve(deps.plugin, db)));
      }
      for (const adapter of deps.adapters ?? []) registry.register(adapter);
      const authorizer = resolve(deps.authorizer, db);
      const catalog = deps.catalog === undefined ? undefined : resolve(deps.catalog, db);
      const sources = new QuerySourceService({
        db,
        repository,
        ...(catalog === undefined ? {} : { catalog }),
      });
      const execution = new QueryExecutionService({ db, repository, sources, registry });
      const results = new QueryResultService({
        db,
        repository,
        files: resolve(deps.files, db),
        ...(catalog === undefined ? {} : { catalog }),
        authorizer,
        sensitivity,
        logger: { warn: (obj: Record<string, unknown>, msg: string) => context.logger.warn(obj, msg) },
      });
      registerQueryRoutes(app, {
        sources,
        execution,
        results,
        authenticator: resolve(deps.authenticator, db),
        spaces: resolve(deps.spaces, db),
        authorizer,
        agentDirectory: resolve(deps.agentDirectory, db),
      });
    },
  };
}
