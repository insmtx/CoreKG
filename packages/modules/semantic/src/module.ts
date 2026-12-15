import { withTransaction, type Db, type ModuleDefinition } from "@corekg/framework";
import { EntityService } from "./application/entity-service.js";
import { EventService } from "./application/event-service.js";
import { FactService } from "./application/fact-service.js";
import { GraphOntologyService } from "./application/graph-ontology-service.js";
import type { GraphNamespaceWriter, GraphTransactions } from "./application/graph-ports.js";
import { GraphQueryService } from "./application/graph-query-service.js";
import { GraphService } from "./application/graph-service.js";
import { OntologyService } from "./application/ontology-service.js";
import {
  RecognitionService,
  type RecognitionGateway,
} from "./application/recognition-service.js";
import { ResolutionService } from "./application/resolution-service.js";
import { RelationService } from "./application/relation-service.js";
import { PostgresEntityRepository } from "./infrastructure/postgres-entity.repository.js";
import { PostgresEventRepository } from "./infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "./infrastructure/postgres-fact.repository.js";
import { PostgresGraphRepository } from "./infrastructure/postgres-graph.repository.js";
import { PostgresGraphQueryRepository } from "./infrastructure/postgres-graph-query.repository.js";
import { PostgresOntologyRepository } from "./infrastructure/postgres-ontology.repository.js";
import { PostgresRelationRepository } from "./infrastructure/postgres-relation.repository.js";
import {
  PostgresResolutionRepository,
  PostgresResolutionTransactions,
} from "./infrastructure/postgres-resolution.repository.js";
import { registerEntityRoutes } from "./interfaces/entity.routes.js";
import { registerEventRoutes } from "./interfaces/event.routes.js";
import { registerFactRoutes } from "./interfaces/fact.routes.js";
import { registerGraphRoutes } from "./interfaces/graph.routes.js";
import { registerGraphQueryRoutes } from "./interfaces/graph-query.routes.js";
import { registerRecognitionRoutes } from "./interfaces/recognition.routes.js";
import { registerRelationRoutes } from "./interfaces/relation.routes.js";
import { registerResolutionRoutes } from "./interfaces/resolution.routes.js";
import type {
  Authenticator,
  Authorizer,
  NamespaceDirectory,
  ReadableNamespaces,
} from "./interfaces/http.js";

export interface SemanticModuleDeps {
  authenticator: (db: Db) => Authenticator;
  namespaceDirectory: (db: Db) => NamespaceDirectory;
  /** Writes graph namespaces through tenancy; only used inside a graph transaction. */
  graphNamespaces: (db: Db) => GraphNamespaceWriter;
  authorizer: (db: Db) => Authorizer;
  readableNamespaces: (db: Db) => ReadableNamespaces;
  gateway: () => RecognitionGateway;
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
      const namespaceDirectory = deps.namespaceDirectory(db);
      const authorizer = deps.authorizer(db);
      const recognitions = new RecognitionService(deps.gateway());

      const relationDeps = {
        relations: new RelationService(new PostgresRelationRepository(db), entityRepository, ontology),
        entities,
        authenticator,
        authorizer,
        namespaceDirectory,
      };
      const graphRepository = new PostgresGraphRepository(db);
      const graphTransactions: GraphTransactions = {
        run: (fn) =>
          withTransaction(db, (trx) =>
            fn({
              graphs: new PostgresGraphRepository(trx),
              namespaces: deps.graphNamespaces(trx),
              ontologies: new PostgresOntologyRepository(trx),
            }),
          ),
      };

      registerGraphRoutes(app, {
        graphs: new GraphService(graphRepository, graphTransactions),
        ontology: new GraphOntologyService(graphTransactions),
        entities,
        relations: relationDeps.relations,
        authenticator,
        authorizer,
        namespaceDirectory,
        readableNamespaces: deps.readableNamespaces(db),
      });
      registerGraphQueryRoutes(app, {
        graphs: new GraphService(graphRepository, graphTransactions),
        query: new GraphQueryService(graphRepository, new PostgresGraphQueryRepository(db)),
        authenticator,
        authorizer,
      });
      registerRecognitionRoutes(app, { recognitions, authenticator });
      registerEntityRoutes(app, { entities, authenticator, authorizer, namespaceDirectory });
      registerRelationRoutes(app, relationDeps);
      registerFactRoutes(app, {
        facts: new FactService(new PostgresFactRepository(db), entityRepository),
        entities,
        authenticator,
        authorizer,
        namespaceDirectory,
      });
      registerEventRoutes(app, {
        events: new EventService(new PostgresEventRepository(db), entityRepository),
        entities,
        authenticator,
        authorizer,
        namespaceDirectory,
      });
      registerResolutionRoutes(app, {
        resolutions: new ResolutionService(
          new PostgresResolutionRepository(db),
          new PostgresResolutionTransactions(db),
        ),
        authenticator,
        authorizer,
        namespaceDirectory,
      });
    },
  };
}
