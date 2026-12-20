import {
  PostgresJobQueue,
  PostgresOutboxWriter,
  allowAllPluginGate,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
} from "@corekg/framework";
import { SourceService } from "./application/source-service.js";
import { DatabaseConnectionService } from "./application/connection-service.js";
import { asDatabaseConnector, type DatabaseConnector } from "./application/connection-ports.js";
import type { ApiKeyDirectory } from "./application/database-grant-ports.js";
import { DatabaseExecutionService } from "./application/database-execution-service.js";
import { DatabaseGrantService } from "./application/database-grant-service.js";
import { DatabaseHistoryService } from "./application/database-history-service.js";
import type { NamespaceAccess } from "./application/namespace-access.js";
import { DatabaseRequestGrantEffects } from "./application/database-request-effects.js";
import { DatabaseRequestService } from "./application/database-request-service.js";
import { DatabaseAgentService } from "./application/database-agent-service.js";
import type { DocumentIngestPort, SourceConnector, SyncJobQueue } from "./application/ports.js";
import { SyncService } from "./application/sync-service.js";
import { PostgresDatabaseConnectionRepository } from "./infrastructure/postgres-connection.repository.js";
import { PostgresDatabaseGrantRepository } from "./infrastructure/postgres-database-grant.repository.js";
import { PostgresDatabaseConnectionCleanupRepository } from "./infrastructure/postgres-database-cleanup.repository.js";
import { PostgresDatabaseHistoryRepository } from "./infrastructure/postgres-database-history.repository.js";
import { PostgresDatabaseRequestRepository } from "./infrastructure/postgres-database-request.repository.js";
import { PostgresSourceRepository } from "./infrastructure/postgres-source.repository.js";
import { registerDbBrowserRoutes } from "./interfaces/db-browser.routes.js";
import { registerDatabaseRoutes } from "./interfaces/database.routes.js";
import { registerDatabaseAgentRoutes } from "./interfaces/database-agent.routes.js";
import {
  registerSourceRoutes,
  type AuthorizerLike,
  type SourceAuthenticator,
  type SpaceDirectoryLike,
} from "./interfaces/source.routes.js";
import type { Source, SourceType } from "./domain/source.js";

export interface SourceModuleDeps {
  authenticator: SourceAuthenticator | ((db: Db) => SourceAuthenticator);
  spaces: SpaceDirectoryLike | ((db: Db) => SpaceDirectoryLike);
  authorizer: AuthorizerLike | ((db: Db) => AuthorizerLike);
  connectors: Map<SourceType, SourceConnector> | ((db: Db) => Map<SourceType, SourceConnector>);
  jobs?: SyncJobQueue | ((db: Db) => SyncJobQueue);
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  apiKeyDirectory?: ApiKeyDirectory | ((db: Db) => ApiKeyDirectory);
  namespaceAccess?: NamespaceAccess | ((db: Db) => NamespaceAccess);
  /** Hands the constructed services to the backend (federated-query wiring, R10). */
  onServices?: (services: SourceModuleServices) => void;
}

/** Constructed in register(); fields are present only when the service was built. */
export interface SourceModuleServices {
  connections?: DatabaseConnectionService;
  grants?: DatabaseGrantService;
  execution?: DatabaseExecutionService;
  connector?: DatabaseConnector;
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export function createSourceModule(deps: SourceModuleDeps): ModuleDefinition {
  return {
    name: "source",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("source module skipped: DATABASE_URL is not set");
        return;
      }
      const connectors = resolve(deps.connectors, context.db);
      const databaseConnector = asDatabaseConnector(connectors.get("database"));
      const gate = deps.gate === undefined ? allowAllPluginGate : resolve(deps.gate, context.db);
      const outbox = new PostgresOutboxWriter();
      const requestRepository = new PostgresDatabaseRequestRepository(context.db);
      const connections =
        databaseConnector === undefined
          ? undefined
          : new DatabaseConnectionService({
              db: context.db,
              repository: new PostgresDatabaseConnectionRepository(context.db),
              connector: databaseConnector,
              cleanup: new PostgresDatabaseConnectionCleanupRepository(),
              outbox,
            });
      const history =
        connections === undefined || databaseConnector === undefined
          ? undefined
          : new DatabaseHistoryService({
              db: context.db,
              repository: new PostgresDatabaseHistoryRepository(context.db),
              connections,
              connector: databaseConnector,
            });
      const execution =
        connections === undefined || databaseConnector === undefined || history === undefined
          ? undefined
          : new DatabaseExecutionService({
              db: context.db,
              connections,
              connector: databaseConnector,
              history,
              outbox,
            });
      // Hoisted for the onServices hand-off (R10); same construction rules as before.
      const grants =
        connections === undefined || deps.apiKeyDirectory === undefined
          ? undefined
          : new DatabaseGrantService({
              db: context.db,
              repository: new PostgresDatabaseGrantRepository(context.db),
              connections,
              apiKeys: resolve(deps.apiKeyDirectory, context.db),
              effects: new DatabaseRequestGrantEffects(requestRepository),
              outbox,
            });
      const service = new SourceService({
        db: context.db,
        repository: new PostgresSourceRepository(context.db),
        connectors,
        jobs:
          deps.jobs === undefined
            ? new PostgresJobQueue(context.db)
            : resolve(deps.jobs, context.db),
        gate,
        ...(connections === undefined ? {} : { connections }),
      });
      const authenticator = resolve(deps.authenticator, context.db);
      const spaces = resolve(deps.spaces, context.db);
      const authorizer = resolve(deps.authorizer, context.db);
      registerSourceRoutes(app, { service, authenticator, spaces, authorizer });
      registerDbBrowserRoutes(app, {
        service,
        connectors,
        authenticator,
        spaces,
        authorizer,
        gate,
        ...(connections === undefined ? {} : { connections }),
      });
      if (connections !== undefined) {
        const requests =
          grants === undefined ||
          execution === undefined ||
          databaseConnector === undefined ||
          deps.namespaceAccess === undefined
            ? undefined
            : new DatabaseRequestService({
                db: context.db,
                repository: requestRepository,
                connections,
                grants,
                execution,
                connector: databaseConnector,
                namespaceAccess: resolve(deps.namespaceAccess, context.db),
                outbox,
              });
        registerDatabaseRoutes(app, {
          connections,
          ...(grants === undefined ? {} : { grants }),
          ...(execution === undefined ? {} : { execution }),
          ...(history === undefined ? {} : { history }),
          ...(requests === undefined ? {} : { requests }),
          authenticator,
          spaces,
          authorizer,
          gate,
        });
        if (
          grants !== undefined &&
          execution !== undefined &&
          requests !== undefined &&
          deps.namespaceAccess !== undefined
        ) {
          const namespaceAccess = resolve(deps.namespaceAccess, context.db);
          const agent = new DatabaseAgentService({
            connections,
            grants,
            execution,
            requests,
            namespaceAccess,
            namespacePublicIds: (orgId, namespaceIds) => spaces.publicIds(orgId, namespaceIds),
          });
          registerDatabaseAgentRoutes(app, {
            agent,
            authenticator,
            spaces,
            authorizer,
            namespaceAccess,
            gate,
          });
        }
      }
      // Backend holders (federated query, R10): only constructed services are handed over.
      deps.onServices?.({
        ...(connections === undefined ? {} : { connections }),
        ...(grants === undefined ? {} : { grants }),
        ...(execution === undefined ? {} : { execution }),
        ...(databaseConnector === undefined ? {} : { connector: databaseConnector }),
      });
    },
  };
}

/** Used by the sync job worker; connectors are injected so the module stays free of in… */
export function createSourceSyncService(
  db: Db,
  documents: DocumentIngestPort,
  connectors: Map<SourceType, SourceConnector>,
  gate: NamespacePluginGate = allowAllPluginGate,
  configResolver?: (source: Source) => Promise<unknown>,
): SyncService {
  return new SyncService({
    db,
    repository: new PostgresSourceRepository(db),
    connectors,
    documents,
    outbox: new PostgresOutboxWriter(),
    gate,
    ...(configResolver === undefined ? {} : { configResolver }),
  });
}
