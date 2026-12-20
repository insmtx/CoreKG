import {
  AppError,
  allowAllPluginGate,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { CatalogServicePort } from "@corekg/catalog";
import type { AgentDirectory } from "@corekg/chat";
import type { AuthorizerPrincipal, PermissionService, SensitivityGate } from "@corekg/permission";
import { createMemoryEnqueuer, type MemoryEnqueuer } from "./application/memory-enqueuer.js";
import { MemoryEmbeddingService } from "./application/memory-embedding-service.js";
import { MemoryRecallService, memoryPrincipal } from "./application/memory-recall-service.js";
import { MemoryWriteService } from "./application/memory-write-service.js";
import type {
  MemoryEmbeddingGateway,
  MemoryNamespaceAccess,
  MemoryVectorRecallPort,
} from "./application/ports.js";
import { PostgresMemoryRepository } from "./infrastructure/postgres-memory.repository.js";
import { PostgresMemorySearch } from "./infrastructure/postgres-memory-search.js";
import { PostgresMemoryVectorRepository } from "./infrastructure/postgres-memory-vector.repository.js";
import {
  registerMemoryRoutes,
  type MemoryAuthenticator,
  type MemoryAuthorizerLike,
  type MemorySpacesLike,
} from "./interfaces/memory.routes.js";

type Resolvable<T> = T | ((db: Db) => T);

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export interface MemoryModuleDeps {
  authenticator: Resolvable<MemoryAuthenticator>;
  spaces: Resolvable<MemorySpacesLike>;
  authorizer: Resolvable<MemoryAuthorizerLike>;
  sensitivity: Resolvable<SensitivityGate>;
  /** Enables cross-namespace shared reads; without it only the routed ns. */
  permission?: Resolvable<PermissionService>;
  agentDirectory: Resolvable<AgentDirectory>;
  /** First namespace-scoped write registers the memory_space catalog asset. */
  catalog?: Resolvable<CatalogServicePort>;
  /** Vector candidate source override; absent means lexical-only recall. */
  embedding?: Resolvable<MemoryVectorRecallPort>;
  /** Enables the write-time vector projection and profile-scoped ANN recall. */
  embeddingGateway?: Resolvable<MemoryEmbeddingGateway>;
  /**
   * Kept for wiring parity with other modules. Memory is a baseline
   * capability (no plugin manifest), so nothing calls requireEnabled on it.
   */
  gate?: Resolvable<NamespacePluginGate>;
  /** Hands the job-queue enqueuer to the backend's chat turn hook. */
  onEnqueuer?: (enqueuer: MemoryEnqueuer) => void;
  /** Hands write/recall services to the backend so cross-module adapters (federated query) can call them. */
  onServices?: (services: MemoryModuleServices) => void;
}

/** Public service surface of the memory module (storage/plugin onServices pattern). */
export interface MemoryModuleServices {
  writeService: MemoryWriteService;
  recallService: MemoryRecallService;
}

export function createMemoryModule(deps: MemoryModuleDeps): ModuleDefinition {
  return {
    name: "memory",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("memory module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      deps.onEnqueuer?.(createMemoryEnqueuer(db));
      const authorizer = resolve(deps.authorizer, db);
      const agentDirectory = resolve(deps.agentDirectory, db);
      // Fail-closed namespace gate shared by the write and read services.
      const namespaceAccess: MemoryNamespaceAccess = {
        async require({ actor, action }) {
          const principal: AuthorizerPrincipal = memoryPrincipal(actor);
          try {
            await authorizer.require({
              principal,
              action,
              resourceType: "space",
              resourceId: actor.namespaceId,
              namespaceId: actor.namespaceId,
            });
            return true;
          } catch (error) {
            if (error instanceof AppError && error.code === "permission_denied") return false;
            throw error;
          }
        },
      };
      const gate = deps.gate === undefined ? allowAllPluginGate : resolve(deps.gate, db);
      void gate; // baseline capability: no plugin key to gate on until a manifest exists
      const embeddingService =
        deps.embeddingGateway === undefined
          ? undefined
          : new MemoryEmbeddingService({
              gateway: resolve(deps.embeddingGateway, db),
              repository: new PostgresMemoryVectorRepository(db),
            });
      const writeService = new MemoryWriteService({
        db,
        repository: new PostgresMemoryRepository(db),
        namespaceAccess,
        agentDirectory,
        ...(deps.catalog === undefined ? {} : { catalog: resolve(deps.catalog, db) }),
        ...(embeddingService === undefined
          ? {}
          : {
              embedding: embeddingService,
              logger: { warn: (obj: unknown, msg: string) => context.logger.warn(obj, msg) },
            }),
      });
      const vector = deps.embedding === undefined ? embeddingService : resolve(deps.embedding, db);
      const recallService = new MemoryRecallService({
        db,
        search: new PostgresMemorySearch(db),
        namespaceAccess,
        sensitivity: resolve(deps.sensitivity, db),
        ...(deps.permission === undefined ? {} : { permission: resolve(deps.permission, db) }),
        agentDirectory,
        ...(vector === undefined ? {} : { vector }),
      });
      deps.onServices?.({ writeService, recallService });
      registerMemoryRoutes(app, {
        writeService,
        recallService,
        authenticator: resolve(deps.authenticator, db),
        spaces: resolve(deps.spaces, db),
        authorizer,
        agentDirectory,
      });
    },
  };
}
