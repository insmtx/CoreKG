import { z } from "zod";
import { loadConfig } from "./load-config.js";

const schema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  NODE_ENV: z.string().default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().url().optional(),
  MIGRATIONS_DIR: z.string().optional(),
  MODULES: z.string().optional(),
});

export interface ServerConfig {
  service: string;
  host: string;
  port: number;
  env: string;
  logLevel: string;
  databaseUrl?: string;
  /** Defaults to <repo>/backend/scripts/postgres. */
  migrationsDir?: string;
  /** modules.enabled switch; undefined means all registered modules. */
  modules?: string[];
}

export function loadServerConfig(service: string, env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = loadConfig(schema, { env });
  return {
    service,
    host: parsed.HOST,
    port: parsed.PORT,
    env: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    ...(parsed.DATABASE_URL === undefined ? {} : { databaseUrl: parsed.DATABASE_URL }),
    ...(parsed.MIGRATIONS_DIR === undefined ? {} : { migrationsDir: parsed.MIGRATIONS_DIR }),
    ...(parsed.MODULES === undefined
      ? {}
      : { modules: parsed.MODULES.split(",").map((name) => name.trim()).filter(Boolean) }),
  };
}
