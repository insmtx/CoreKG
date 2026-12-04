import type { Logger } from "pino";
import type { ServerConfig } from "../config/server-config.js";
import type { Db } from "../db/client.js";
import { createServer, type AppServer } from "../http/server.js";

export interface ModuleContext {
  config: ServerConfig;
  logger: Logger;
  /** Undefined when the service started without DATABASE_URL. */
  db?: Db;
}

export interface ModuleDefinition {
  name: string;
  register?(app: AppServer, context: ModuleContext): void;
  /** Runs before listen; use for idempotent seed and warm-up. */
  onInit?(context: ModuleContext): void | Promise<void>;
  shutdown?(): void | Promise<void>;
}

export interface CreateApplicationOptions {
  config: ServerConfig;
  modules: readonly ModuleDefinition[];
  logger?: Logger;
  db?: Db;
}

export interface Application {
  app: AppServer;
  listen(): Promise<string>;
  close(): Promise<void>;
}

export function createApplication(options: CreateApplicationOptions): Application {
  const { config, db } = options;
  const app = createServer(config, options.logger === undefined ? {} : { logger: options.logger });
  const context: ModuleContext = {
    config,
    logger: app.log,
    ...(db === undefined ? {} : { db }),
  };
  const enabled =
    config.modules === undefined || config.modules.length === 0
      ? undefined
      : new Set(config.modules);
  const modules = options.modules.filter((module) => enabled === undefined || enabled.has(module.name));
  const moduleContext = (module: ModuleDefinition): ModuleContext => ({
    ...context,
    logger: context.logger.child({ module: module.name }),
  });

  for (const module of modules) {
    module.register?.(app, moduleContext(module));
  }
  app.log.info({ modules: modules.map((module) => module.name) }, "modules enabled");

  let initialized = false;
  const initialize = async (): Promise<void> => {
    if (initialized) {
      return;
    }
    initialized = true;
    for (const module of modules) {
      await module.onInit?.(moduleContext(module));
    }
  };

  return {
    app,
    listen: async () => {
      await initialize();
      return app.listen({ host: config.host, port: config.port });
    },
    close: async () => {
      try {
        for (const module of [...modules].reverse()) {
          await module.shutdown?.();
        }
      } finally {
        await app.close();
      }
    },
  };
}
