import type { Db, ModuleDefinition } from "@corekg/framework";
import { ExcelQaService } from "./application/excel-qa-service.js";
import type { ExcelChatPort, ExcelQueryPort } from "./application/ports.js";
import {
  registerExcelQaRoutes,
  type AuthorizerLike,
  type ContextAuthenticator,
  type SpaceDirectoryLike,
} from "./interfaces/excel.routes.js";

export interface ContextModuleDeps {
  authenticator: ContextAuthenticator | ((db: Db) => ContextAuthenticator);
  spaces: SpaceDirectoryLike | ((db: Db) => SpaceDirectoryLike);
  authorizer: AuthorizerLike | ((db: Db) => AuthorizerLike);
  /** Adapt the model gateway's `qa` scene with `createModelChatPort`. */
  gateway: ExcelChatPort | ((db: Db) => ExcelChatPort);
  /** Implemented by the document module's `createExcelQueryPort`. */
  tables: ExcelQueryPort | ((db: Db) => ExcelQueryPort);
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
      registerExcelQaRoutes(app, {
        service: new ExcelQaService({
          tables,
          chat: resolve(deps.gateway, context.db),
        }),
        tables,
        authenticator: resolve(deps.authenticator, context.db),
        spaces: resolve(deps.spaces, context.db),
        authorizer: resolve(deps.authorizer, context.db),
      });
    },
  };
}
