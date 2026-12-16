export { createPluginModule } from "./module.js";
export type { PluginModuleDeps } from "./module.js";
export { NamespacePluginService } from "./application/plugin-service.js";
export type {
  NamespacePluginServiceDeps,
  UpdateNamespacePluginInput,
} from "./application/plugin-service.js";
export { createNamespacePluginGate } from "./application/gate.js";
export type {
  NamespacePluginRepository,
  Trx,
  UpsertNamespacePluginInput,
} from "./application/ports.js";
export { hashPluginConfig } from "./domain/namespace-plugin.js";
export type { NamespacePluginRecord, PluginStatus } from "./domain/namespace-plugin.js";
export { PostgresNamespacePluginRepository } from "./infrastructure/postgres-plugin.repository.js";
export { registerPluginRoutes } from "./interfaces/plugin.routes.js";
export type {
  PluginAuthenticator,
  PluginAuthorizerLike,
  PluginPrincipal,
  PluginRouteDeps,
  PluginSpaceDirectoryLike,
} from "./interfaces/plugin.routes.js";
