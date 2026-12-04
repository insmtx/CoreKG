import multipart from "@fastify/multipart";
import {
  PostgresOutboxWriter,
  type Db,
  type ModuleDefinition,
  type ObjectStoragePort,
} from "@corekg/framework";
import { DocumentService } from "./application/document-service.js";
import type { ParseEnqueuer } from "./application/ports.js";
import { PostgresDocumentRepository } from "./infrastructure/postgres-document.repository.js";
import {
  registerDocumentRoutes,
  type AuthorizerLike,
  type DocumentAuthenticator,
  type SpaceDirectoryLike,
} from "./interfaces/document.routes.js";

const DEFAULT_UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;

export interface DocumentModuleDeps {
  storage: ObjectStoragePort;
  authenticator: DocumentAuthenticator | ((db: Db) => DocumentAuthenticator);
  spaces: SpaceDirectoryLike | ((db: Db) => SpaceDirectoryLike);
  authorizer: AuthorizerLike | ((db: Db) => AuthorizerLike);
  /** Wired by the processing module in 2.7; uploads parse nothing until then. */
  parseQueue?: ParseEnqueuer;
  env?: NodeJS.ProcessEnv;
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

export function createDocumentModule(deps: DocumentModuleDeps): ModuleDefinition {
  return {
    name: "document",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("document module skipped: DATABASE_URL is not set");
        return;
      }
      const env = deps.env ?? process.env;
      const maxBytes = Number(env.UPLOAD_MAX_BYTES);
      const fileSize =
        Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_UPLOAD_MAX_BYTES;
      app.register(multipart, { limits: { fileSize, files: 1, fields: 10 } });

      registerDocumentRoutes(app, {
        service: new DocumentService({
          db: context.db,
          repository: new PostgresDocumentRepository(context.db),
          storage: deps.storage,
          outbox: new PostgresOutboxWriter(),
          // shortcut: no parse queue before 2.7; tasks 2.7 wires the processing module.
          parseQueue: deps.parseQueue ?? { enqueue: async () => {} },
        }),
        authenticator: resolve(deps.authenticator, context.db),
        spaces: resolve(deps.spaces, context.db),
        authorizer: resolve(deps.authorizer, context.db),
      });
    },
  };
}
