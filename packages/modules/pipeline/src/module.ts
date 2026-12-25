import type { Db, ModuleDefinition, PluginCatalog } from "@corekg/framework";
import type { PipelineOrchestrator } from "./application/orchestrator.js";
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

export interface PipelineModuleDeps {
  catalog: PluginCatalog;
  authenticator: ProfileAuthenticator | ((db: Db) => ProfileAuthenticator);
  spaces: ProfileSpaceDirectoryLike | ((db: Db) => ProfileSpaceDirectoryLike);
  authorizer: ProfileAuthorizerLike | ((db: Db) => ProfileAuthorizerLike);
  orchestrator?: PipelineOrchestrator | ((db: Db) => PipelineOrchestrator);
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
      const repository = new PostgresPipelineRepository(context.db);
      const service = new ProfileService({
        db: context.db,
        repository,
        catalog: deps.catalog,
      });
      const authenticator = resolve(deps.authenticator, context.db);
      const spaces = resolve(deps.spaces, context.db);
      const authorizer = resolve(deps.authorizer, context.db);
      const orchestrator =
        deps.orchestrator === undefined ? undefined : resolve(deps.orchestrator, context.db);
      registerProfileRoutes(app, {
        service,
        authenticator,
        spaces,
        authorizer,
      });
      registerRunRoutes(app, {
        service: new RunService(repository, orchestrator),
        authenticator,
        spaces,
        authorizer,
      });
    },
  };
}
