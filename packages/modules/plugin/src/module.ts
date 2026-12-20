import {
  PostgresOutboxWriter,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
  type PluginCatalog,
} from "@corekg/framework";
import { createNamespacePluginGate } from "./application/gate.js";
import { NamespacePluginService } from "./application/plugin-service.js";
import { PluginServiceRegistry } from "./application/plugin-service-registry.js";
import { PluginTokenService } from "./application/plugin-token-service.js";
import type { PluginServiceRepository, PluginTokenRepository } from "./application/ports.js";
import { PostgresNamespacePluginRepository } from "./infrastructure/postgres-plugin.repository.js";
import { PostgresPluginServiceRepository } from "./infrastructure/postgres-plugin-service.repository.js";
import { PostgresPluginTokenRepository } from "./infrastructure/postgres-plugin-token.repository.js";
import {
  registerPluginRoutes,
  type PluginAuthenticator,
  type PluginAuthorizerLike,
  type PluginSpaceDirectoryLike,
} from "./interfaces/plugin.routes.js";
import { registerPluginServiceRoutes } from "./interfaces/plugin-service.routes.js";

/** Held by the backend for later phases (runtime routes, query sources). */
export interface PluginModuleServices {
  registry: PluginServiceRegistry;
  tokenService: PluginTokenService;
  serviceRepository: PluginServiceRepository;
  tokenRepository: PluginTokenRepository;
}

export interface PluginModuleDeps {
  catalog: PluginCatalog;
  authenticator: PluginAuthenticator | ((db: Db) => PluginAuthenticator);
  spaces: PluginSpaceDirectoryLike | ((db: Db) => PluginSpaceDirectoryLike);
  authorizer: PluginAuthorizerLike | ((db: Db) => PluginAuthorizerLike);
  /** Defaults to the catalog-backed gate; registry and token routes stay gated. */
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  allowedHosts?: string[];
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
      deps.onServices?.({ registry, tokenService, serviceRepository, tokenRepository });
    },
  };
}
