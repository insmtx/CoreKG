import {
  PostgresOutboxWriter,
  type Db,
  type ModuleDefinition,
  type PluginCatalog,
} from "@corekg/framework";
import { NamespacePluginService } from "./application/plugin-service.js";
import { PostgresNamespacePluginRepository } from "./infrastructure/postgres-plugin.repository.js";
import {
  registerPluginRoutes,
  type PluginAuthenticator,
  type PluginAuthorizerLike,
  type PluginSpaceDirectoryLike,
} from "./interfaces/plugin.routes.js";

export interface PluginModuleDeps {
  catalog: PluginCatalog;
  authenticator: PluginAuthenticator | ((db: Db) => PluginAuthenticator);
  spaces: PluginSpaceDirectoryLike | ((db: Db) => PluginSpaceDirectoryLike);
  authorizer: PluginAuthorizerLike | ((db: Db) => PluginAuthorizerLike);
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
      const service = new NamespacePluginService({
        db: context.db,
        repository: new PostgresNamespacePluginRepository(context.db),
        catalog: deps.catalog,
        outbox: new PostgresOutboxWriter(),
      });
      registerPluginRoutes(app, {
        service,
        authenticator: resolve(deps.authenticator, context.db),
        spaces: resolve(deps.spaces, context.db),
        authorizer: resolve(deps.authorizer, context.db),
      });
    },
  };
}
