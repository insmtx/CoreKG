export {
  createModelGatewayModule,
  createModelGatewayServices,
} from "./module.js";
export type { ModelGatewayModuleDeps, ModelGatewayServices } from "./module.js";
export { AdminService, requireAdmin } from "./application/admin-service.js";
export type {
  AdminServiceOptions,
  ProfileInput,
  ProviderInput,
  QuotaInput,
} from "./application/admin-service.js";
export { ModelGatewayService } from "./application/model-gateway-service.js";
export type {
  ChatRequest,
  EmbedRequest,
  ModelGatewayOptions,
  ProbeResult,
  RerankRequest,
  ToolChatRequest,
} from "./application/model-gateway-service.js";
export { UsageService } from "./application/usage-service.js";
export type { RecordCallInput, UsageServiceOptions } from "./application/usage-service.js";
export { PostgresModelRepository } from "./infrastructure/postgres-model.repository.js";
export type {
  ChatMessage,
  ChatResult,
  ChatStreamChunk,
  ModelDriver,
  ModelPrincipal,
  ModelRepository,
  NewModelCall,
  ProfileValues,
  ProviderValues,
  RankedDocument,
  SecretCipher,
  ToolCall,
  ToolChatMessage,
  ToolChatResult,
  ToolSpec,
} from "./application/ports.js";
export type { ModelAuthenticator } from "./interfaces/authentication.js";
export { registerOpenAiRoutes } from "./interfaces/openai.routes.js";
export type { OpenAiRouteDeps } from "./interfaces/openai.routes.js";
export {
  MODEL_SCENES,
  PROVIDER_TYPES,
  SECRET_REF_PATTERN,
  assertProfileDimensions,
  checkQuota,
  costOf,
  defaultModelCapabilities,
  isAllowedSecretRef,
  periodStart,
} from "./domain/model.js";
export { isHttpUrl } from "@corekg/framework";
export type {
  ModelCall,
  ModelCapabilities,
  ModelProfile,
  ModelProvider,
  ModelProviderType,
  ModelQuota,
  ModelScene,
  ModelSettings,
  ModelStatus,
  ModelUsage,
  QuotaCheck,
  QuotaLimits,
  UsageTotals,
} from "./domain/model.js";
