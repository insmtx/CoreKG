import type { Logger } from "pino";
import type { ServerConfig } from "../config/server-config.js";
import { createServer, type AppServer } from "../http/server.js";

export interface ModuleDefinition {
  name: string;
  register?(app: AppServer): void;
  shutdown?(): void | Promise<void>;
}

export interface CreateApplicationOptions {
  config: ServerConfig;
  modules: readonly ModuleDefinition[];
  logger?: Logger;
}

export interface Application {
  app: AppServer;
  listen(): Promise<string>;
  close(): Promise<void>;
}

export function createApplication(options: CreateApplicationOptions): Application {
  const { config } = options;
  const app = createServer(config, options.logger === undefined ? {} : { logger: options.logger });
  const enabled =
    config.modules === undefined || config.modules.length === 0
      ? undefined
      : new Set(config.modules);
  const modules = options.modules.filter((module) => enabled === undefined || enabled.has(module.name));

  for (const module of modules) {
    module.register?.(app);
  }
  app.log.info({ modules: modules.map((module) => module.name) }, "modules enabled");

  return {
    app,
    listen: () => app.listen({ host: config.host, port: config.port }),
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
