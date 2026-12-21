export { createPluginModule } from "./module.js";
export type { PluginModuleDeps, PluginModuleServices } from "./module.js";
export { NamespacePluginService } from "./application/plugin-service.js";
export type {
  NamespacePluginServiceDeps,
  UpdateNamespacePluginInput,
} from "./application/plugin-service.js";
export { PluginServiceRegistry } from "./application/plugin-service-registry.js";
export type {
  DeletePluginQuerySourceInput,
  ListDeclaredQuerySourcesInput,
  PluginServiceRegistryDeps,
  PutPluginQuerySourceInput,
  RegisterPluginServiceInput,
} from "./application/plugin-service-registry.js";
export { PluginServiceDirectory } from "./application/plugin-service-directory.js";
export type {
  PluginQuerySourceDeclaration,
  PluginServiceDirectoryEntry,
} from "./application/plugin-service-directory.js";
export { PluginServiceInvoker } from "./application/plugin-service-invoker.js";
export type {
  PluginServiceInvokeInput,
  PluginServiceInvokeResult,
  PluginServiceInvokerDeps,
} from "./application/plugin-service-invoker.js";
export {
  createPluginServiceDirectory,
  createPluginServiceInvoker,
} from "./infrastructure/plugin-service-factories.js";
export type { PluginQuerySourceCapability } from "@corekg/contracts";
export { PluginTokenService } from "./application/plugin-token-service.js";
export { PluginRuntimeAuthenticatorService } from "./application/plugin-runtime-auth.js";
export type {
  PluginRuntimeAuthDeps,
  PluginRuntimeAuthenticator,
  PluginRuntimeDeniedAudit,
} from "./application/plugin-runtime-auth.js";
export type {
  PluginRuntimeStoragePort,
  PluginRuntimeStoragePrincipal,
  RuntimeCollection,
  RuntimeFile,
  RuntimeObjectStream,
  RuntimeRecord,
} from "./application/plugin-runtime-storage.js";
export { createPluginRuntimeDeniedAudit } from "./infrastructure/plugin-runtime-denied-audit.js";
export {
  registerPluginRuntimeRoutes,
  RUNTIME_MAX_UPLOAD_BYTES,
} from "./interfaces/plugin-runtime.routes.js";
export type { PluginRuntimeRouteDeps } from "./interfaces/plugin-runtime.routes.js";
export type {
  IssuePluginTokenInput,
  IssuePluginTokenResult,
  PluginTokenServiceDeps,
  RevokePluginTokenInput,
} from "./application/plugin-token-service.js";
export { createNamespacePluginGate } from "./application/gate.js";
export type {
  InsertPluginTokenInput,
  NamespacePluginRepository,
  PluginServiceRepository,
  PluginTokenRepository,
  Trx,
  UpsertNamespacePluginInput,
  UpsertPluginServiceInput,
} from "./application/ports.js";
export { hashPluginConfig } from "./domain/namespace-plugin.js";
export type { NamespacePluginRecord, PluginStatus } from "./domain/namespace-plugin.js";
export {
  PLUGIN_CAPABILITIES_DEFAULT,
  PLUGIN_QUERY_CAPABILITY_KEY,
  PLUGIN_RUNTIME_SCOPES,
  PLUGIN_TOKEN_DEFAULT_DAYS,
  PLUGIN_TOKEN_MAX_DAYS,
  PLUGIN_TOKEN_PREFIX,
  assertPluginServiceEndpoint,
  parseAllowedHosts,
  requirePluginScope,
} from "./domain/plugin-service.js";
export type {
  PluginRuntimePrincipal,
  PluginRuntimeScope,
  PluginServiceRecord,
  PluginServiceStatus,
  PluginTokenRecord,
  PluginTokenStatus,
} from "./domain/plugin-service.js";
export { PostgresNamespacePluginRepository } from "./infrastructure/postgres-plugin.repository.js";
export { PostgresPluginServiceRepository } from "./infrastructure/postgres-plugin-service.repository.js";
export { PostgresPluginTokenRepository } from "./infrastructure/postgres-plugin-token.repository.js";
export { registerPluginRoutes } from "./interfaces/plugin.routes.js";
export type {
  PluginAuthenticator,
  PluginAuthorizerLike,
  PluginPrincipal,
  PluginRouteDeps,
  PluginSpaceDirectoryLike,
} from "./interfaces/plugin.routes.js";
export { registerPluginServiceRoutes } from "./interfaces/plugin-service.routes.js";
export type { PluginServiceRouteDeps } from "./interfaces/plugin-service.routes.js";
