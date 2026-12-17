import type { Db, ModuleDefinition, NamespacePluginGate, PluginCatalog } from "@corekg/framework";
import { ProfileService } from "./application/profile-service.js";
import { RunService } from "./application/run-service.js";
import { PostgresPipelineRepository } from "./infrastructure/postgres-pipeline.repository.js";
import { registerRunRoutes } from "./interfaces/run.routes.js";
import {
  registerProfileRoutes,
  type ProfileAuthenticator,
  type ProfileAuthorizerLike,
  type ProfileSpaceDirectoryLike,
} from "./interfaces/profile.routes.js";

export function pipelineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PIPELINE_ENABLED === "true";
}

export interface PipelineModuleDeps {
  catalog: PluginCatalog;
  authenticator: ProfileAuthenticator | ((db: Db) => ProfileAuthenticator);
  spaces: ProfileSpaceDirectoryLike | ((db: Db) => ProfileSpaceDirectoryLike);
  authorizer: ProfileAuthorizerLike | ((db: Db) => ProfileAuthorizerLike);
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  env?: NodeJS.ProcessEnv;
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export function createPipelineModule(deps: PipelineModuleDeps): ModuleDefinition {
  return {
    name: "pipeline",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("pipeline module skipped: DATABASE_URL is not set");
        return;
      }
      const env = deps.env ?? process.env;
      if (!pipelineEnabled(env)) {
        return;
      }
      const repository = new PostgresPipelineRepository(context.db);
      const gate = deps.gate === undefined ? undefined : resolve(deps.gate, context.db);
      const service = new ProfileService({
        db: context.db,
        repository,
        catalog: deps.catalog,
        ...(gate === undefined ? {} : { gate }),
      });
      const authenticator = resolve(deps.authenticator, context.db);
      const spaces = resolve(deps.spaces, context.db);
      const authorizer = resolve(deps.authorizer, context.db);
      registerProfileRoutes(app, {
        service,
        authenticator,
        spaces,
        authorizer,
        ...(gate === undefined ? {} : { gate }),
      });
      registerRunRoutes(app, {
        service: new RunService(repository),
        authenticator,
        spaces,
        authorizer,
      });
    },
  };
}
