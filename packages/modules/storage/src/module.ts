import multipart from "@fastify/multipart";
import type { AppServer, Db, ModuleDefinition, StreamingObjectStoragePort } from "@corekg/framework";
import type { CatalogServicePort } from "@corekg/catalog";
import type { SensitivityGate } from "@corekg/permission";
import { FileService } from "./application/file-service.js";
import { PluginQuotaService } from "./application/plugin-quota-service.js";
import { PluginCollectionService } from "./application/plugin-collection-service.js";
import { PostgresStorageRepository } from "./infrastructure/postgres-storage.repository.js";
import { PostgresPluginQuotaRepository } from "./infrastructure/postgres-plugin-quota.repository.js";
import { PostgresPluginCollectionRepository } from "./infrastructure/postgres-plugin-collection.repository.js";
import {
  registerStorageRoutes,
  type StorageAuthorizerLike,
  type StorageAuthenticator,
  type StorageSpacesLike,
} from "./interfaces/storage.routes.js";

type Resolvable<T> = T | ((db: Db) => T);

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export interface StorageModuleDeps {
  storage: StreamingObjectStoragePort;
  authenticator: Resolvable<StorageAuthenticator>;
  spaces: Resolvable<StorageSpacesLike>;
  authorizer: Resolvable<StorageAuthorizerLike>;
  /** Inject createSensitivityGate(permission); the routes gate every read/write on it. */
  sensitivity: Resolvable<SensitivityGate>;
  /** Needed by POST /file-bundles; missing port surfaces as catalog_not_configured. */
  catalog?: Resolvable<CatalogServicePort>;
  /** Hard cap for streamed uploads; over-limit requests answer 413. */
  maxUploadBytes?: number;
  /** Held by the backend for later phases (plugin runtime routes). */
  onServices?: (services: StorageModuleServices) => void;
}

/** Constructed in register(); the plugin module consumes these via the backend holder. */
export interface StorageModuleServices {
  fileService: FileService;
  pluginQuotaService: PluginQuotaService;
  pluginCollectionService: PluginCollectionService;
}

const DEFAULT_MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

export function createStorageModule(deps: StorageModuleDeps): ModuleDefinition {
  return {
    name: "storage",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("storage module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const maxUploadBytes = deps.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
      const pluginQuotaService = new PluginQuotaService({
        db,
        repository: new PostgresPluginQuotaRepository(db),
      });
      const pluginCollectionService = new PluginCollectionService({
        db,
        repository: new PostgresPluginCollectionRepository(db),
        quota: pluginQuotaService,
      });
      const service = new FileService({
        db,
        repository: new PostgresStorageRepository(db),
        storage: deps.storage,
        pluginQuota: pluginQuotaService,
        ...(deps.catalog === undefined ? {} : { catalog: resolve(deps.catalog, db) }),
      });
      deps.onServices?.({ fileService: service, pluginQuotaService, pluginCollectionService });
      // Encapsulated scope: multipart registers onto this scope only, so the
      // root-level registration of other modules (document) never collides.
      app.register(async (scope) => {
        scope.register(multipart, { limits: { fileSize: maxUploadBytes, files: 1, fields: 20 } });
        // Fastify types the scope instance with its default logger generics;
        // at runtime it is the same server shape the routes need.
        registerStorageRoutes(scope as unknown as AppServer, {
          service,
          authenticator: resolve(deps.authenticator, db),
          spaces: resolve(deps.spaces, db),
          authorizer: resolve(deps.authorizer, db),
          sensitivity: resolve(deps.sensitivity, db),
          maxUploadBytes,
        });
      });
    },
  };
}
