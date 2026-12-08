import { type Db, type ModuleDefinition } from "@corekg/framework";
import { ProfileService } from "./application/profile-service.js";
import type { StageCatalog } from "./domain/profile.js";
import { PostgresPipelineRepository } from "./infrastructure/postgres-pipeline.repository.js";
import {
  registerProfileRoutes,
  type PipelineAuthenticator,
  type PipelineAuthorizerLike,
  type SpaceDirectoryLike,
} from "./interfaces/profile.routes.js";

export interface PipelineModuleDeps {
  registry: StageCatalog;
  authenticator: PipelineAuthenticator | ((db: Db) => PipelineAuthenticator);
  authorizer: PipelineAuthorizerLike | ((db: Db) => PipelineAuthorizerLike);
  spaces: SpaceDirectoryLike | ((db: Db) => SpaceDirectoryLike);
  /** Lets the backend hand the service to an adapter without a second assembly. */
  onService?: (service: ProfileService) => void;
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
      const service = new ProfileService({
        db: context.db,
        repository: new PostgresPipelineRepository(context.db),
        registry: deps.registry,
      });
      registerProfileRoutes(app, {
        service,
        authenticator: resolve(deps.authenticator, context.db),
        authorizer: resolve(deps.authorizer, context.db),
        spaces: resolve(deps.spaces, context.db),
      });
      deps.onService?.(service);
    },
  };
}
