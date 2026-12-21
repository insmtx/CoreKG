import { AppError, type Db, type ModuleDefinition } from "@corekg/framework";
import { AdminService } from "./application/admin-service.js";
import { ModelGatewayService } from "./application/model-gateway-service.js";
import { UsageService } from "./application/usage-service.js";
import type { ModelDriver, SecretCipher } from "./application/ports.js";
import { PostgresModelRepository } from "./infrastructure/postgres-model.repository.js";
import { createSecretCipher } from "./infrastructure/secret-cipher.js";
import type { ModelAuthenticator } from "./interfaces/authentication.js";
import { registerModelRoutes } from "./interfaces/model.routes.js";
import { registerOpenAiRoutes } from "./interfaces/openai.routes.js";

export interface ModelGatewayModuleDeps {
  driver?: ModelDriver;
  /** Injected by the backend; a function lets it build the authenticator from the module db. */
  authenticator?: ModelAuthenticator | ((db: Db) => ModelAuthenticator);
  env?: NodeJS.ProcessEnv;
  /** Defaults to a cipher built from `MODEL_ENCRYPTION_KEY`. */
  cipher?: SecretCipher;
  flushIntervalMs?: number;
  onUsageError?: (error: Error) => void;
  /** Lets the backend share the same gateway and started usage buffer. */
  onServices?: (services: ModelGatewayServices) => void;
}

export interface ModelGatewayServices {
  repository: PostgresModelRepository;
  usage: UsageService;
  gateway: ModelGatewayService;
  admin: AdminService;
}

const unavailableDriver: ModelDriver = {
  async chat() {
    throw new AppError("model_driver_unavailable", 501, "model_driver_not_configured");
  },
  // Mirrors the driver contract without a stream.
  async *chatStream() {
    throw new AppError("model_driver_unavailable", 501, "model_driver_not_configured");
  },
  async chatTools() {
    throw new AppError("model_driver_unavailable", 501, "model_driver_not_configured");
  },
  async embed() {
    throw new AppError("model_driver_unavailable", 501, "model_driver_not_configured");
  },
  async rerank() {
    throw new AppError("model_driver_unavailable", 501, "model_driver_not_configured");
  },
};

export function createModelGatewayServices(
  db: Db,
  deps: ModelGatewayModuleDeps = {},
): ModelGatewayServices {
  const repository = new PostgresModelRepository(db);
  const env = deps.env ?? process.env;
  const cipher = deps.cipher ?? createSecretCipher(env.MODEL_ENCRYPTION_KEY);
  const usage = new UsageService({
    repository,
    ...(deps.flushIntervalMs === undefined ? {} : { flushIntervalMs: deps.flushIntervalMs }),
    ...(deps.onUsageError === undefined ? {} : { onError: deps.onUsageError }),
  });
  const gateway = new ModelGatewayService({
    repository,
    driver: deps.driver ?? unavailableDriver,
    usage,
    secrets: env,
    ...(cipher === undefined ? {} : { cipher }),
  });
  const hosts = allowedProviderHosts(env);
  const admin = new AdminService({
    repository,
    gateway,
    ...(cipher === undefined ? {} : { cipher }),
    ...(hosts.length === 0 ? {} : { allowedProviderHosts: hosts }),
  });
  return { repository, usage, gateway, admin };
}

function allowedProviderHosts(env: NodeJS.ProcessEnv): string[] {
  return (env.MODEL_PROVIDER_HOST_ALLOWLIST ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== "");
}

export function createModelGatewayModule(deps: ModelGatewayModuleDeps = {}): ModuleDefinition {
  let services: ModelGatewayServices | undefined;

  return {
    name: "model-gateway",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("model-gateway module skipped: DATABASE_URL is not set");
        return;
      }
      services = createModelGatewayServices(context.db, deps);
      deps.onServices?.(services);
      if (deps.authenticator === undefined) {
        context.logger.warn("model-gateway routes skipped: authenticator is not provided");
        return;
      }
      const authenticator =
        typeof deps.authenticator === "function"
          ? deps.authenticator(context.db)
          : deps.authenticator;
      registerModelRoutes(app, {
        admin: services.admin,
        authenticator,
      });
      registerOpenAiRoutes(app, {
        gateway: services.gateway,
        authenticator,
      });
    },
    onInit() {
      services?.usage.start();
    },
    async shutdown() {
      await services?.usage.stop();
    },
  };
}
