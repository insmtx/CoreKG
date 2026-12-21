import type { Db, ModuleDefinition, NamespacePluginGate } from "@corekg/framework";
import { ContextService } from "./application/context-service.js";
import { ExcelQaService } from "./application/excel-qa-service.js";
import type {
  ContextRetrievalPort,
  ExcelChatPort,
  ExcelQueryPort,
} from "./application/ports.js";
import { registerContextRoutes } from "./interfaces/context.routes.js";
import {
  registerExcelQaRoutes,
  type AuthorizerLike,
  type ContextAuthenticator,
  type NamespaceDirectoryLike,
} from "./interfaces/excel.routes.js";

export interface ContextModuleDeps {
  authenticator: ContextAuthenticator | ((db: Db) => ContextAuthenticator);
  spaces: NamespaceDirectoryLike | ((db: Db) => NamespaceDirectoryLike);
  authorizer: AuthorizerLike | ((db: Db) => AuthorizerLike);
  /** Adapt the model gateway's `qa` scene with `createModelChatPort`. */
  gateway: ExcelChatPort | ((db: Db) => ExcelChatPort);
  /** Implemented by the document module's `createExcelQueryPort`. */
  tables: ExcelQueryPort | ((db: Db) => ExcelQueryPort);
  /** Enables `/v3/context/resolve`; omitted by callers that only need Excel. */
  retrieval?: ContextRetrievalPort | ((db: Db) => ContextRetrievalPort);
  gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate);
  now?: () => Date;
  /** Lets chat reuse the same Excel and context instances instead of a second build. */
  onServices?: (services: { excel: ExcelQaService; context?: ContextService }) => void;
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export function createContextModule(deps: ContextModuleDeps): ModuleDefinition {
  return {
    name: "context",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("context module skipped: DATABASE_URL is not set");
        return;
      }
      const tables = resolve(deps.tables, context.db);
      const authenticator = resolve(deps.authenticator, context.db);
      const spaces = resolve(deps.spaces, context.db);
      const contextService =
        deps.retrieval === undefined
          ? undefined
          : new ContextService({
              retrieval: resolve(deps.retrieval, context.db),
              ...(deps.now === undefined ? {} : { now: deps.now }),
            });
      const excelService = new ExcelQaService({
        tables,
        chat: resolve(deps.gateway, context.db),
      });
      deps.onServices?.({
        excel: excelService,
        ...(contextService === undefined ? {} : { context: contextService }),
      });
      if (contextService !== undefined) {
        registerContextRoutes(app, { service: contextService, authenticator, spaces });
      }
      registerExcelQaRoutes(app, {
        service: excelService,
        tables,
        authenticator,
        spaces,
        authorizer: resolve(deps.authorizer, context.db),
        ...(deps.gate === undefined ? {} : { gate: resolve(deps.gate, context.db) }),
      });
    },
  };
}
