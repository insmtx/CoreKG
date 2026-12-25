import {
  PostgresJobQueue,
  type Db,
  type ModuleDefinition,
  type ObjectStoragePort,
  type PluginCatalog,
} from "@corekg/framework";
import { ParseService } from "./application/parse-service.js";
import { createParserResolver } from "./domain/parser-router.js";

export { PARSE_QUEUE as PARSE_QUEUE_NAME } from "./application/parse-service.js";
import { PostgresProcessingRepository } from "./infrastructure/postgres-processing.repository.js";
import { registerParseRoutes } from "./interfaces/parse.routes.js";

export interface ProcessingModuleDeps {
  storage: ObjectStoragePort;
  /** Defaults to `INTERNAL_API_TOKEN`; without it the internal routes stay off. */
  token?: string;
  env?: NodeJS.ProcessEnv;
  leaseMs?: number;
  parserCatalog?: PluginCatalog;
  externalOperations?: import("./application/ports.js").ExternalOperationRunner;
}

export interface ProcessingExtraDeps {
  excelImporter?: import("./application/ports.js").ExcelImportPort;
  parserCatalog?: PluginCatalog;
  externalOperations?: import("./application/ports.js").ExternalOperationRunner;
}

export interface ProcessingServices {
  parse: ParseService;
  storage: ObjectStoragePort;
}

export function createProcessingServices(
  db: Db,
  deps: ProcessingExtraDeps & {
    storage: ObjectStoragePort;
    env?: NodeJS.ProcessEnv;
    leaseMs?: number;
  },
): ProcessingServices {
  const env = deps.env ?? process.env;
  const internalBaseUrl =
    env.INTERNAL_API_BASE_URL?.replace(/\/$/, "") ?? `http://127.0.0.1:${env.PORT ?? "8080"}`;
  const leaseMs = deps.leaseMs ?? Number(env.PARSE_LEASE_MS);
  return {
    storage: deps.storage,
    parse: new ParseService({
      db,
      jobs: new PostgresJobQueue(db),
      storage: deps.storage,
      repository: new PostgresProcessingRepository(db),
      internalBaseUrl,
      ...(Number.isSafeInteger(leaseMs) && leaseMs > 0 ? { leaseMs } : {}),
      ...(deps.excelImporter === undefined ? {} : { excelImporter: deps.excelImporter }),
      ...(deps.parserCatalog === undefined
        ? {}
        : { parserResolver: createParserResolver(deps.parserCatalog) }),
      ...(deps.externalOperations === undefined
        ? {}
        : { externalOperations: deps.externalOperations }),
    }),
  };
}

/** Lets the document module own enqueue without importing the parse service. */
export function createParseEnqueuer(
  db: Db,
  deps: ProcessingExtraDeps & {
    storage: ObjectStoragePort;
    env?: NodeJS.ProcessEnv;
    leaseMs?: number;
  },
): { enqueue: ParseService["enqueue"] } {
  const services = createProcessingServices(db, deps);
  return {
    enqueue: (input) => services.parse.enqueue(input),
  };
}

export function createProcessingModule(deps: ProcessingModuleDeps): ModuleDefinition {
  return {
    name: "processing",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("processing module skipped: DATABASE_URL is not set");
        return;
      }
      const env = deps.env ?? process.env;
      const token = deps.token ?? env.INTERNAL_API_TOKEN ?? "";
      if (token === "") {
        context.logger.warn("processing routes skipped: INTERNAL_API_TOKEN is not set");
        return;
      }
      const services = createProcessingServices(context.db, {
        storage: deps.storage,
        ...(deps.env === undefined ? {} : { env: deps.env }),
        ...(deps.leaseMs === undefined ? {} : { leaseMs: deps.leaseMs }),
        ...(deps.parserCatalog === undefined ? {} : { parserCatalog: deps.parserCatalog }),
        ...(deps.externalOperations === undefined
          ? {}
          : { externalOperations: deps.externalOperations }),
      });
      registerParseRoutes(app, { service: services.parse, token });
    },
  };
}
