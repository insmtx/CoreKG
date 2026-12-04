import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ServerConfig } from "../config/server-config.js";
import { createDb, destroyDb, type Db } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import {
  createApplication,
  type Application,
  type ModuleDefinition,
} from "./application.js";
import { shutdownTelemetry } from "../observability/telemetry.js";

export interface StartServiceOptions {
  config: ServerConfig;
  modules: readonly ModuleDefinition[];
}

/**
 * Boots a service: migrations (when DATABASE_URL is set), module init, HTTP
 * listen and idempotent SIGTERM/SIGINT shutdown. Shared by every backend entry
 * point.
 */
export async function startService(options: StartServiceOptions): Promise<Application> {
  const { config } = options;
  let db: Db | undefined;
  let application: Application | undefined;
  let closed = false;

  const shutdown = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    try {
      await application?.close();
    } finally {
      if (db !== undefined) {
        await destroyDb(db);
      }
      await shutdownTelemetry();
    }
  };

  const handleSignal = (): void => {
    void shutdown().catch((error: unknown) => {
      console.error("shutdown failed", error);
      process.exit(1);
    });
  };

  process.once("SIGTERM", handleSignal);
  process.once("SIGINT", handleSignal);

  try {
    if (config.databaseUrl !== undefined) {
      db = createDb(config.databaseUrl);
      const dir = config.migrationsDir ?? defaultMigrationsDir();
      if (!existsSync(dir)) {
        throw new Error(`migrations dir not found: ${dir}`);
      }
      await runMigrations(db, dir);
    }
    application = createApplication({
      config,
      modules: options.modules,
      ...(db === undefined ? {} : { db }),
    });
    await application.listen();
    return application;
  } catch (error) {
    await shutdown();
    throw error;
  }
}

function defaultMigrationsDir(): string {
  return join(findRepoRoot(process.cwd()), "database/migrations");
}

function findRepoRoot(start: string): string {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return start;
    }
    dir = parent;
  }
}
