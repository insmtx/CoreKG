import type { Id } from "@corekg/shared";
import type {
  ModelCapabilities,
  ModelProfile,
  ModelProvider,
  ModelProviderType,
  ModelQuota,
  ModelScene,
  ModelSettings,
  ModelStatus,
  ModelUsage,
  UsageTotals,
} from "../domain/model.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  content: string;
  tokensIn: number;
  tokensOut: number;
  /** Internal id of the profile that actually answered; may be the fallback. */
  profileId: Id;
}

export interface ChatStreamChunk {
  delta: string;
  tokensOut: number | null;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolChatResult {
  content: string;
  toolCalls: ToolCall[];
  tokensIn: number;
  tokensOut: number;
}

export interface RankedDocument {
  index: number;
  score: number;
}

/**
 * Upstream model driver. Implemented in `packages/integrations/model-gateway`;
 * modules only see this port and never import the adapter.
 */
export interface ModelDriver {
  /** Drivers do not know profile ids; the gateway stamps `ChatResult.profileId`. */
  chat(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    signal?: AbortSignal;
  }): Promise<Omit<ChatResult, "profileId">>;

  chatStream(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    signal?: AbortSignal;
  }): AsyncGenerator<ChatStreamChunk>;

  chatTools?(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    signal?: AbortSignal;
  }): Promise<ToolChatResult>;

  embed(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    texts: string[];
    signal?: AbortSignal;
  }): Promise<number[][]>;

  rerank(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    query: string;
    documents: string[];
    topN: number;
    signal?: AbortSignal;
  }): Promise<RankedDocument[]>;
}

export interface ModelPrincipal {
  orgId: Id;
  sysRole?: string;
}

/** Encrypts provider keys at rest; implemented in infrastructure. */
export interface SecretCipher {
  encrypt(plain: string): string;
  decrypt(ciphertext: string): string;
}

export interface ProviderValues {
  type: ModelProviderType;
  name: string;
  package: string;
  baseUrl: string;
  settings: ModelSettings;
  secretRef: string;
  /** Empty when the key comes from the env var named by secretRef. */
  apiKeyCiphertext: string;
  status: ModelStatus;
}

export interface ProfileValues {
  providerId: Id;
  scene: ModelScene;
  model: string;
  name: string;
  capabilities: ModelCapabilities;
  settings: ModelSettings;
  dimensions: number | null;
  normalization: string;
  distanceMetric: "cosine" | "l2" | "ip";
  version: number;
  priceInPer1k: number;
  priceOutPer1k: number;
  fallbackProfileId: Id | null;
  isPrimary: boolean;
  status: ModelStatus;
}

export interface NewModelCall {
  orgId: Id;
  profileId: Id;
  model: string;
  scene: ModelScene;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  status: "succeeded" | "failed";
  fallback: boolean;
  error: string;
  cost: number;
  traceId: string;
}

export interface ModelRepository {
  listProviders(orgId: Id): Promise<ModelProvider[]>;
  getProvider(orgId: Id, publicId: string): Promise<ModelProvider | undefined>;
  getProviderById(orgId: Id, id: Id): Promise<ModelProvider | undefined>;
  createProvider(orgId: Id, values: ProviderValues): Promise<ModelProvider>;
  updateProvider(orgId: Id, publicId: string, values: ProviderValues): Promise<ModelProvider>;
  deleteProvider(orgId: Id, publicId: string): Promise<boolean>;

  listProfiles(orgId: Id): Promise<ModelProfile[]>;
  getProfile(orgId: Id, publicId: string): Promise<ModelProfile | undefined>;
  getProfileById(orgId: Id, id: Id): Promise<ModelProfile | undefined>;
  primaryProfile(orgId: Id, scene: ModelScene): Promise<ModelProfile | undefined>;
  createProfile(orgId: Id, values: ProfileValues): Promise<ModelProfile>;
  updateProfile(orgId: Id, publicId: string, values: ProfileValues): Promise<ModelProfile>;
  deleteProfile(orgId: Id, publicId: string): Promise<boolean>;

  recordCalls(calls: readonly NewModelCall[]): Promise<void>;
  addUsage(
    orgId: Id,
    profileId: Id,
    period: string,
    delta: UsageTotals & { calls: number },
  ): Promise<void>;
  usageFor(orgId: Id, profileId: Id, period: string): Promise<UsageTotals>;
  /** Sum across every profile in a scene; quotas are per org and scene. */
  sceneUsage(orgId: Id, scene: ModelScene, period: string): Promise<UsageTotals>;
  usageRange(orgId: Id, from: string, to: string): Promise<ModelUsage[]>;

  getQuota(orgId: Id, scene: ModelScene): Promise<ModelQuota | undefined>;
  listQuotas(orgId: Id): Promise<ModelQuota[]>;
  setQuota(
    orgId: Id,
    scene: ModelScene,
    limits: { monthlyTokens: number | null; monthlyCost: number | null; requestsPerMinute: number | null },
  ): Promise<ModelQuota>;
}
