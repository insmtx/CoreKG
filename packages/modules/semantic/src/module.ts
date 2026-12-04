import type { Db, ModuleDefinition } from "@corekg/framework";
import { EntityService } from "./application/entity-service.js";
import { EventService } from "./application/event-service.js";
import { FactService } from "./application/fact-service.js";
import { OntologyService } from "./application/ontology-service.js";
import { ResolutionService } from "./application/resolution-service.js";
import { RelationService } from "./application/relation-service.js";
import { PostgresEntityRepository } from "./infrastructure/postgres-entity.repository.js";
import { PostgresEventRepository } from "./infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "./infrastructure/postgres-fact.repository.js";
import { PostgresOntologyRepository } from "./infrastructure/postgres-ontology.repository.js";
import { PostgresRelationRepository } from "./infrastructure/postgres-relation.repository.js";
import {
  PostgresResolutionRepository,
  PostgresResolutionTransactions,
} from "./infrastructure/postgres-resolution.repository.js";
import { registerEntityRoutes } from "./interfaces/entity.routes.js";
import { registerEventRoutes } from "./interfaces/event.routes.js";
import { registerFactRoutes } from "./interfaces/fact.routes.js";
import { registerRelationRoutes } from "./interfaces/relation.routes.js";
import { registerResolutionRoutes } from "./interfaces/resolution.routes.js";
import type { Authenticator, SpaceDirectory } from "./interfaces/http.js";

export interface SemanticModuleDeps {
  authenticator: (db: Db) => Authenticator;
  spaceDirectory: (db: Db) => SpaceDirectory;
}

/**
 * Graph CRUD for `insgraph`. Ports are injected by the assembly layer so this
 * module never imports tenancy or permission code.
 */
export function createSemanticModule(deps: SemanticModuleDeps): ModuleDefinition {
  return {
    name: "semantic",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("semantic module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const ontology = new OntologyService(new PostgresOntologyRepository(db));
      const entityRepository = new PostgresEntityRepository(db);
      const entities = new EntityService(entityRepository, ontology);
      const authenticator = deps.authenticator(db);
      const spaces = deps.spaceDirectory(db);

      const relationDeps = {
        relations: new RelationService(new PostgresRelationRepository(db), entityRepository, ontology),
        entities,
        authenticator,
        spaces,
      };
      registerEntityRoutes(app, { entities, authenticator, spaces });
      registerRelationRoutes(app, relationDeps);
      registerFactRoutes(app, {
        facts: new FactService(new PostgresFactRepository(db), entityRepository, ontology),
        entities,
        authenticator,
        spaces,
      });
      registerEventRoutes(app, {
        events: new EventService(new PostgresEventRepository(db), entityRepository),
        entities,
        authenticator,
        spaces,
      });
      registerResolutionRoutes(app, {
        resolutions: new ResolutionService(
          new PostgresResolutionRepository(db),
          new PostgresResolutionTransactions(db),
        ),
        authenticator,
        spaces,
      });
    },
  };
}
