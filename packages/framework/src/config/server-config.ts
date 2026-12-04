import { z } from "zod";
import { loadConfig } from "./load-config.js";

const emptyToUndefined = (value: unknown): unknown => (value === "" ? undefined : value);
const optionalText = z.preprocess(emptyToUndefined, z.string().optional());

const schema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  NODE_ENV: z.string().default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  SLOW_REQUEST_MS: z.coerce.number().int().positive().default(1000),
  DATABASE_URL: z.string().url().optional(),
  MIGRATIONS_DIR: z.string().optional(),
  MODULES: z.string().optional(),
  // Compose passes blank strings for every declared variable; blanks mean "not configured".
  BOOTSTRAP_ORG_NAME: optionalText,
  BOOTSTRAP_ADMIN_EMAIL: z.preprocess(emptyToUndefined, z.string().email().optional()),
  BOOTSTRAP_ADMIN_PASSWORD: optionalText,
  BOOTSTRAP_ADMIN_NAME: optionalText,
  BOOTSTRAP_DOMAIN_NAME: optionalText,
  BOOTSTRAP_JWT_SECRET: optionalText,
  BOOTSTRAP_API_KEY: optionalText,
  SERVICE_IDENTITY_SECRET: z.string().optional(),
});

export interface BootstrapConfig {
  orgName: string;
  adminEmail: string;
  adminPassword: string;
  adminName?: string;
  domainName?: string;
  jwtSecret?: string;
  apiKey?: string;
}

export interface ServerConfig {
  service: string;
  host: string;
  port: number;
  env: string;
  logLevel: string;
  /** Requests slower than this are logged at warn; defaults to 1000ms. */
  slowRequestMs?: number;
  databaseUrl?: string;
  /** Defaults to <repo>/database/migrations. */
  migrationsDir?: string;
  /** modules.enabled switch; undefined means all registered modules. */
  modules?: string[];
  /** Set only when all three BOOTSTRAP_* values are present. */
  bootstrap?: BootstrapConfig;
  /** Shared secret for the service-to-service `X-Knowledge-Identity` header. */
  serviceIdentitySecret?: string;
}

export function loadServerConfig(service: string, env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = loadConfig(schema, { env });
  return {
    service,
    host: parsed.HOST,
    port: parsed.PORT,
    env: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    slowRequestMs: parsed.SLOW_REQUEST_MS,
    ...(parsed.DATABASE_URL === undefined ? {} : { databaseUrl: parsed.DATABASE_URL }),
    ...(parsed.MIGRATIONS_DIR === undefined ? {} : { migrationsDir: parsed.MIGRATIONS_DIR }),
    ...(parsed.MODULES === undefined
      ? {}
      : { modules: parsed.MODULES.split(",").map((name) => name.trim()).filter(Boolean) }),
    ...(parsed.SERVICE_IDENTITY_SECRET === undefined
      ? {}
      : { serviceIdentitySecret: parsed.SERVICE_IDENTITY_SECRET }),
    ...(parsed.BOOTSTRAP_ORG_NAME === undefined ||
    parsed.BOOTSTRAP_ADMIN_EMAIL === undefined ||
    parsed.BOOTSTRAP_ADMIN_PASSWORD === undefined
      ? {}
      : {
          bootstrap: {
            orgName: parsed.BOOTSTRAP_ORG_NAME,
            adminEmail: parsed.BOOTSTRAP_ADMIN_EMAIL,
            adminPassword: parsed.BOOTSTRAP_ADMIN_PASSWORD,
            ...(parsed.BOOTSTRAP_ADMIN_NAME === undefined
              ? {}
              : { adminName: parsed.BOOTSTRAP_ADMIN_NAME }),
            ...(parsed.BOOTSTRAP_DOMAIN_NAME === undefined
              ? {}
              : { domainName: parsed.BOOTSTRAP_DOMAIN_NAME }),
            ...(parsed.BOOTSTRAP_JWT_SECRET === undefined
              ? {}
              : { jwtSecret: parsed.BOOTSTRAP_JWT_SECRET }),
            ...(parsed.BOOTSTRAP_API_KEY === undefined
              ? {}
              : { apiKey: parsed.BOOTSTRAP_API_KEY }),
          },
        }),
  };
}
