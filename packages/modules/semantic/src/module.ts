import multipart from "@fastify/multipart";
import {
  allowAllPluginGate,
  IMPORT_MAX_FILE_BYTES,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority, NamespaceRolePort } from "@corekg/permission";
import {
  createAuthorizer,
  createGraphReadContextAuthority,
  createPermissionService,
  createPostgresReadFilter,
} from "@corekg/permission";
import { EntityOperationService } from "./application/entity-operation-service.js";
import { EntityService } from "./application/entity-service.js";
import { EovBackfillService } from "./application/eov-backfill.js";
import { EovBindingService } from "./application/eov-binding-service.js";
import { EventService } from "./application/event-service.js";
import { FactService } from "./application/fact-service.js";
import { GraphConflictService } from "./application/graph-conflict-service.js";
import { GraphBulkService } from "./application/graph-bulk-service.js";
import { GraphExportService } from "./application/graph-export-service.js";
import { GraphImportService } from "./application/graph-import-service.js";
import { GraphOntologyService } from "./application/graph-ontology-service.js";
import { GraphPathService } from "./application/graph-path-service.js";
import type { GraphTransactions } from "./application/graph-ports.js";
import type { SourceCandidateReader } from "./application/ports.js";
import { GraphQueryService } from "./application/graph-query-service.js";
import { GraphTemporalService } from "./application/graph-temporal-service.js";
import { GraphService } from "./application/graph-service.js";
import { GraphSearchService } from "./application/graph-search-service.js";
import type { GraphIndexEmbeddingSource } from "./application/graph-index-service.js";
import { createGraphIndexEnqueuer } from "./application/graph-index-enqueuer.js";
import { rebuildGraphIndex } from "./application/graph-index-verify.js";
import type { GraphSearchPort } from "./application/graph-search-port.js";
import { ObjectHistoryService } from "./application/object-history-service.js";
import { OntologyService } from "./application/ontology-service.js";
import { OntologyManagementService } from "./application/ontology-management-service.js";
import { OntologyResolver } from "./application/ontology-resolver.js";
import {
  RecognitionService,
  type RecognitionGateway,
} from "./application/recognition-service.js";
import { ResolutionService } from "./application/resolution-service.js";
import { createResolutionEnqueuer } from "./application/resolution-enqueuer.js";
import { RelationService } from "./application/relation-service.js";
import { createResolutionGeneration } from "./infrastructure/resolution-generation.factory.js";
import { PostgresEntityOperationTransactions } from "./infrastructure/postgres-entity-operation.repository.js";
import {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "./infrastructure/postgres-entity.repository.js";
import { PostgresEovBindingRepository } from "./infrastructure/postgres-eov-binding.repository.js";
import { PostgresEventRepository } from "./infrastructure/postgres-event.repository.js";
import { PostgresFactRepository } from "./infrastructure/postgres-fact.repository.js";
import { PostgresGraphRepository } from "./infrastructure/postgres-graph.repository.js";
import { PostgresGraphQueryRepository } from "./infrastructure/postgres-graph-query.repository.js";
import { PostgresKnowledgeTransactions } from "./infrastructure/postgres-knowledge.transactions.js";
import { PostgresObjectHistoryRepository } from "./infrastructure/postgres-object-history.repository.js";
import { PostgresOntologyRepository } from "./infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyManagementTransactions } from "./infrastructure/postgres-ontology-management.repository.js";
import { PostgresOntologyResolutionStore } from "./infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "./infrastructure/postgres-relation.repository.js";
import { PostgresGraphSearchRepository } from "./infrastructure/postgres-graph-search.repository.js";
import {
  PostgresResolutionRepository,
  PostgresResolutionTransactions,
} from "./infrastructure/postgres-resolution.repository.js";
import { registerEntityOperationRoutes } from "./interfaces/entity-operation.routes.js";
import { registerEntityRoutes } from "./interfaces/entity.routes.js";
import { registerEventRoutes } from "./interfaces/event.routes.js";
import { registerFactRoutes } from "./interfaces/fact.routes.js";
import { registerGraphExploreRoutes } from "./interfaces/graph-explore.routes.js";
import { registerGraphRoutes } from "./interfaces/graph.routes.js";
import { registerGraphQueryRoutes } from "./interfaces/graph-query.routes.js";
import { registerGraphSearchRoutes } from "./interfaces/graph-search.routes.js";
import { registerHistoryRoutes } from "./interfaces/history.routes.js";
import { registerOntologyBindingRoutes } from "./interfaces/ontology-binding.routes.js";
import { registerOntologyRoutes } from "./interfaces/ontology.routes.js";
import { registerRecognitionRoutes } from "./interfaces/recognition.routes.js";
import { registerRelationRoutes } from "./interfaces/relation.routes.js";
import { registerResolutionRoutes } from "./interfaces/resolution.routes.js";
import { registerRevisionRoutes } from "./interfaces/revision.routes.js";
import type {
  Authenticator,
  Authorizer,
  NamespaceDirectory,
  ReadableNamespaces,
} from "./interfaces/http.js";

export interface SemanticModuleDeps {
  authenticator: (db: Db) => Authenticator;
  namespaceDirectory: (db: Db) => NamespaceDirectory;
  authorizer: (db: Db) => Authorizer;
  readableNamespaces: (db: Db) => ReadableNamespaces;
  /** Issues/verifies the fail-closed capability behind every graph read. */
  graphReadAuthority: (db: Db) => GraphReadContextAuthority;
  gateway: () => RecognitionGateway;
  /** Capability gate for semantic writes; defaults to allow-all. */
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  /** Reverse candidate mappings for fact/event detail; absent yields []. */
  sourceCandidates?: (db: Db) => SourceCandidateReader;
  /** Environment for GRAPH_QUERY_TIMEOUT_MS; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Embedding gateway for graph search/index; absent degrades to keyword. */
  graphEmbeddings?: () => GraphIndexEmbeddingSource | undefined;
  /** Namespace roles for the rebuild route; absent fails closed (403). */
  namespaceRoles?: (db: Db) => NamespaceRolePort;
}

const unavailableEmbeddings: GraphIndexEmbeddingSource = {
  primaryProfile: async () => undefined,
  embed: async () => {
    throw new Error("embedding_unavailable");
  },
};

/**
 * Graph search port for other backends (corekg retrieval). Shares one
 * authority between issue (retriever) and verify (port); when omitted the
 * authority is built from the standard permission stack.
 */
export function createGraphSearchPort(input: {
  db: Db;
  embeddings?: GraphIndexEmbeddingSource;
  authority?: GraphReadContextAuthority;
}): { authority: GraphReadContextAuthority; port: GraphSearchPort } {
  const authority =
    input.authority ??
    createGraphReadContextAuthority({
      readFilter: createPostgresReadFilter(),
      authorize: createAuthorizer(createPermissionService(input.db)),
    });
  const port = new GraphSearchService({
    authority,
    repos: {
      entities: new PostgresEntityRepository(input.db),
      relations: new PostgresRelationRepository(input.db),
      facts: new PostgresFactRepository(input.db),
      events: new PostgresEventRepository(input.db),
    },
    vectors: new PostgresGraphSearchRepository(input.db),
    embeddings: input.embeddings ?? unavailableEmbeddings,
  });
  return { authority, port };
}

/**
 * Graph CRUD for `insgraph`. Ports are injected by the assembly layer so this
 * module never imports tenancy or permission code.
 */
export function createSemanticModule(deps: SemanticModuleDeps): ModuleDefinition {
  // Built in register, reused by onInit so the backfill shares the same
  // transaction scope (and outbox writer) as the request paths.
  let graphTransactions: GraphTransactions | undefined;
  return {
    name: "semantic",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("semantic module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const env = deps.env ?? process.env;
      const rawTimeout = Number(env["GRAPH_QUERY_TIMEOUT_MS"]);
      const queryTimeoutMs = Number.isInteger(rawTimeout) && rawTimeout > 0 ? rawTimeout : 5000;
      app.register(multipart, {
        limits: { fileSize: IMPORT_MAX_FILE_BYTES, files: 1, fields: 10 },
      });
      const gate =
        deps.gate === undefined
          ? allowAllPluginGate
          : typeof deps.gate === "function"
            ? deps.gate(db)
            : deps.gate;
      const ontologyResolver = new OntologyResolver(new PostgresOntologyResolutionStore(db));
      const graphRepository = new PostgresGraphRepository(db);
      const ontology = new OntologyService(
        new PostgresOntologyRepository(db),
        ontologyResolver,
        graphRepository,
      );
      const entityRepository = new PostgresEntityRepository(db);
      const relationRepository = new PostgresRelationRepository(db);
      const factRepository = new PostgresFactRepository(db);
      const eventRepository = new PostgresEventRepository(db);
      const authority = deps.graphReadAuthority(db);
      const entities = new EntityService(
        entityRepository,
        ontology,
        authority,
        new PostgresEntityTransactions(db),
        { relations: relationRepository, facts: factRepository },
      );
      const authenticator = deps.authenticator(db);
      const namespaceDirectory = deps.namespaceDirectory(db);
      const authorizer = deps.authorizer(db);
      const gateway = deps.gateway();
      const recognitions = new RecognitionService(gateway);
      const outbox = new PostgresOutboxWriter();

      const relationDeps = {
        relations: new RelationService(
          relationRepository,
          entityRepository,
          ontology,
          authority,
          new PostgresRelationTransactions(db, outbox),
        ),
        entities,
        authenticator,
        authorizer,
        authority,
        namespaceDirectory,
        gate,
      };
      graphTransactions = {
        run: (fn) =>
          withTransaction(db, (trx) =>
            fn({
              graphs: new PostgresGraphRepository(trx),
              ontologies: new PostgresOntologyRepository(trx),
              entities: new PostgresEntityRepository(trx),
              relations: new PostgresRelationRepository(trx),
              binding: new PostgresEovBindingRepository(trx, outbox),
            }),
          ),
      };

      const graphService = new GraphService(graphRepository, graphTransactions);
      registerGraphRoutes(app, {
        graphs: graphService,
        ontology: new GraphOntologyService(graphTransactions),
        entities,
        relations: relationDeps.relations,
        imports: new GraphImportService({ transactions: graphTransactions, gateway }),
        authenticator,
        authorizer,
        namespaceDirectory,
        readableNamespaces: deps.readableNamespaces(db),
        gate,
      });
      registerOntologyBindingRoutes(app, {
        binding: new EovBindingService(graphTransactions),
        graphs: graphService,
        authenticator,
        authorizer,
        gate,
      });
      registerOntologyRoutes(app, {
        ontologies: new OntologyManagementService(new PostgresOntologyManagementTransactions(db)),
        authenticator,
      });
      const queryRepository = new PostgresGraphQueryRepository(db, queryTimeoutMs);
      const knowledgeTransactions = new PostgresKnowledgeTransactions(db, outbox);
      const factService = new FactService(
        factRepository,
        entityRepository,
        ontology,
        authority,
        knowledgeTransactions,
        queryRepository,
        deps.sourceCandidates?.(db),
      );
      const eventService = new EventService(
        eventRepository,
        entityRepository,
        ontology,
        authority,
        knowledgeTransactions,
        queryRepository,
        deps.sourceCandidates?.(db),
      );
      const temporal = new GraphTemporalService(
        graphRepository,
        queryRepository,
        factRepository,
        eventRepository,
        entityRepository,
        authority,
      );
      registerGraphQueryRoutes(app, {
        graphs: graphService,
        query: new GraphQueryService(graphRepository, queryRepository, authority),
        temporal,
        authenticator,
        authority,
      });
      const searchVectors = new PostgresGraphSearchRepository(db);
      const searchRepos = {
        entities: entityRepository,
        relations: relationRepository,
        facts: factRepository,
        events: eventRepository,
      };
      const graphEmbeddings = deps.graphEmbeddings?.() ?? unavailableEmbeddings;
      registerGraphSearchRoutes(app, {
        authenticator,
        authorizer,
        graphs: graphService,
        authority,
        service: new GraphSearchService({
          authority,
          repos: searchRepos,
          vectors: searchVectors,
          embeddings: graphEmbeddings,
        }),
        gate,
        // Without a role port nobody passes the manager check: fail closed.
        namespaceRoles: deps.namespaceRoles?.(db) ?? { roleNames: async () => [] },
        rebuild: (scope) =>
          rebuildGraphIndex(
            { repos: searchRepos, vectors: searchVectors, enqueuer: createGraphIndexEnqueuer(db) },
            scope,
          ),
      });
      registerGraphExploreRoutes(app, {
        paths: new GraphPathService(graphRepository, queryRepository, queryRepository, authority),
        bulk: new GraphBulkService({
          entities,
          relations: relationDeps.relations,
          facts: factService,
          events: eventService,
          entityRepo: entityRepository,
          relationRepo: relationRepository,
          factRepo: factRepository,
          eventRepo: eventRepository,
        }),
        exports: new GraphExportService(graphRepository, queryRepository, authority),
        graphs: graphService,
        authenticator,
        authorizer,
        authority,
        gate,
      });
      registerRecognitionRoutes(app, { recognitions, authenticator, namespaceDirectory, gate });
      registerEntityRoutes(app, { entities, authenticator, authorizer, authority, namespaceDirectory, gate });
      registerRelationRoutes(app, relationDeps);
      registerFactRoutes(app, {
        facts: factService,
        entities,
        authenticator,
        authorizer,
        authority,
        namespaceDirectory,
        gate,
      });
      registerEventRoutes(app, {
        events: eventService,
        entities,
        authenticator,
        authorizer,
        authority,
        namespaceDirectory,
        gate,
      });
      registerRevisionRoutes(app, {
        graphs: graphService,
        temporal,
        conflicts: new GraphConflictService(
          graphRepository,
          factRepository,
          queryRepository,
          knowledgeTransactions,
          authority,
        ),
        authenticator,
        authorizer,
        authority,
        gate,
      });
      registerHistoryRoutes(app, {
        history: new ObjectHistoryService(
          new PostgresObjectHistoryRepository(db),
          {
            entities: entityRepository,
            relations: relationRepository,
            facts: factRepository,
            events: eventRepository,
          },
          authority,
          deps.sourceCandidates?.(db),
        ),
        authenticator,
        authorizer,
        authority,
      });
      const entityOperations = new EntityOperationService(
        new PostgresEntityOperationTransactions(db, outbox),
        ontology,
      );
      registerResolutionRoutes(app, {
        resolutions: new ResolutionService(
          new PostgresResolutionRepository(db),
          new PostgresResolutionTransactions(db),
          entityOperations,
          authority,
        ),
        // Sync layers run here; layers 4-6 run in the worker's resolve queue.
        // The embedding lookup verifies vectors against authoritative content.
        generation: createResolutionGeneration(db, {
          enqueuer: createResolutionEnqueuer(db),
          embeddings: searchVectors,
        }),
        graphs: graphService,
        authenticator,
        authorizer,
        authority,
        namespaceDirectory,
        gate,
      });
      registerEntityOperationRoutes(app, {
        operations: entityOperations,
        authenticator,
        authorizer,
        authority,
        namespaceDirectory,
        gate,
      });
    },
    async onInit(context) {
      if (graphTransactions === undefined) return;
      // Legacy graphs without a binding get their initial EOV through the same
      // writer the request paths use; failures are logged per graph, not fatal.
      const result = await new EovBackfillService(graphTransactions).backfillUnbound();
      if (result.bound > 0) {
        context.logger.info({ bound: result.bound }, "bound legacy graphs to effective ontologies");
      }
      for (const failure of result.failed) {
        context.logger.error(
          { graphId: failure.graphId, error: failure.message },
          "legacy graph ontology backfill failed",
        );
      }
    },
  };
}
