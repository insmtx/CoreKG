import multipart from "@fastify/multipart";
import {
  PostgresOutboxWriter,
  type AppServer,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
  type PluginCatalog,
} from "@corekg/framework";
import { createNamespacePluginGate } from "./application/gate.js";
import { NamespacePluginService } from "./application/plugin-service.js";
import type { PluginServiceDirectory } from "./application/plugin-service-directory.js";
import type { PluginServiceInvoker } from "./application/plugin-service-invoker.js";
import { PluginServiceRegistry } from "./application/plugin-service-registry.js";
import { PluginTokenService } from "./application/plugin-token-service.js";
import {
  PluginRuntimeAuthenticatorService,
  type PluginRuntimeAuthenticator,
} from "./application/plugin-runtime-auth.js";
import type { PluginRuntimeStoragePort } from "./application/plugin-runtime-storage.js";
import type { PluginServiceRepository, PluginTokenRepository } from "./application/ports.js";
import { createPluginRuntimeDeniedAudit } from "./infrastructure/plugin-runtime-denied-audit.js";
import {
  createPluginServiceDirectory,
  createPluginServiceInvoker,
} from "./infrastructure/plugin-service-factories.js";
import { PostgresNamespacePluginRepository } from "./infrastructure/postgres-plugin.repository.js";
import { PostgresPluginServiceRepository } from "./infrastructure/postgres-plugin-service.repository.js";
import { PostgresPluginTokenRepository } from "./infrastructure/postgres-plugin-token.repository.js";
import {
  registerPluginRoutes,
  type PluginAuthenticator,
  type PluginAuthorizerLike,
  type PluginSpaceDirectoryLike,
} from "./interfaces/plugin.routes.js";
import {
  registerPluginRuntimeRoutes,
  RUNTIME_MAX_UPLOAD_BYTES,
} from "./interfaces/plugin-runtime.routes.js";
import { registerPluginServiceRoutes } from "./interfaces/plugin-service.routes.js";

/** Held by the backend for later phases (query sources, invoker). */
export interface PluginModuleServices {
  registry: PluginServiceRegistry;
  tokenService: PluginTokenService;
  serviceRepository: PluginServiceRepository;
  tokenRepository: PluginTokenRepository;
  runtimeAuth: PluginRuntimeAuthenticator;
  directory: PluginServiceDirectory;
  invoker: PluginServiceInvoker;
}

export interface PluginModuleDeps {
  catalog: PluginCatalog;
  authenticator: PluginAuthenticator | ((db: Db) => PluginAuthenticator);
  spaces: PluginSpaceDirectoryLike | ((db: Db) => PluginSpaceDirectoryLike);
  authorizer: PluginAuthorizerLike | ((db: Db) => PluginAuthorizerLike);
  /** Defaults to the catalog-backed gate; registry and token routes stay gated. */
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  allowedHosts?: string[];
  /** HMAC key for outbound plugin callbacks; empty makes the invoker refuse. */
  callbackSecret?: string;
  /** Structural storage services (R9); the backend wires the storage module. */
  storagePlugin: PluginRuntimeStoragePort | ((db: Db) => PluginRuntimeStoragePort);
  onServices?: (services: PluginModuleServices) => void;
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export function createPluginModule(deps: PluginModuleDeps): ModuleDefinition {
  return {
    name: "plugin",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("plugin module skipped: DATABASE_URL is not set");
        return;
      }
      const authenticator = resolve(deps.authenticator, context.db);
      const spaces = resolve(deps.spaces, context.db);
      const authorizer = resolve(deps.authorizer, context.db);
      const service = new NamespacePluginService({
        db: context.db,
        repository: new PostgresNamespacePluginRepository(context.db),
        catalog: deps.catalog,
        outbox: new PostgresOutboxWriter(),
      });
      registerPluginRoutes(app, { service, authenticator, spaces, authorizer });

      const gate = resolve(
        deps.gate ?? ((db: Db) => createNamespacePluginGate({ db, catalog: deps.catalog })),
        context.db,
      );
      const serviceRepository = new PostgresPluginServiceRepository(context.db);
      const tokenRepository = new PostgresPluginTokenRepository(context.db);
      const registry = new PluginServiceRegistry({
        db: context.db,
        repository: serviceRepository,
        gate,
        allowedHosts: deps.allowedHosts ?? [],
      });
      const tokenService = new PluginTokenService({
        db: context.db,
        services: serviceRepository,
        tokens: tokenRepository,
      });
      registerPluginServiceRoutes(app, {
        registry,
        tokenService,
        gate,
        authenticator,
        spaces,
        authorizer,
      });

      const runtimeAuth = new PluginRuntimeAuthenticatorService({
        tokenService,
        gate,
        spaces,
        auditDenied: createPluginRuntimeDeniedAudit(context.db, context.logger),
      });
      const directory = createPluginServiceDirectory(context.db);
      const invoker = createPluginServiceInvoker({
        db: context.db,
        callbackSecret: deps.callbackSecret ?? "",
      });
      const storagePlugin = resolve(deps.storagePlugin, context.db);
      // Encapsulated scope: multipart registers onto this scope only, so other
      // modules' root-level registrations never collide (same as storage).
      app.register(async (scope) => {
        scope.register(multipart, {
          limits: { fileSize: RUNTIME_MAX_UPLOAD_BYTES, files: 1, fields: 20 },
        });
        registerPluginRuntimeRoutes(scope as unknown as AppServer, {
          runtimeAuth,
          storagePlugin,
          querySources: registry,
        });
      });
      deps.onServices?.({
        registry,
        tokenService,
        serviceRepository,
        tokenRepository,
        runtimeAuth,
        directory,
        invoker,
      });
    },
  };
}
