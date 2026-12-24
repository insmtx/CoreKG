import { AppError, isHttpUrl } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  MODEL_SCENES,
  PROVIDER_TYPES,
  assertProfileDimensions,
  defaultModelCapabilities,
  isAllowedSecretRef,
  periodStart,
  type ModelCapabilities,
  type ModelProfile,
  type ModelProvider,
  type ModelProviderType,
  type ModelQuota,
  type ModelScene,
  type ModelSettings,
  type ModelStatus,
  type ModelUsage,
} from "../domain/model.js";
import type { ModelPrincipal, ModelRepository, ProfileValues, ProviderValues, SecretCipher } from "./ports.js";
import type { ModelGatewayService, ProbeResult } from "./model-gateway-service.js";

export interface ProviderInput {
  type?: ModelProviderType;
  name?: string;
  package?: string;
  baseUrl?: string;
  /** Extension settings; baseURL/apiKey are accepted here and moved to secure columns. */
  settings?: ModelSettings;
  secretRef?: string;
  /** Plaintext key from the admin form; encrypted before it reaches the repository. */
  apiKey?: string;
  status?: ModelStatus;
}

export interface ProfileInput {
  providerId?: string;
  scene?: ModelScene;
  model?: string;
  name?: string;
  capabilities?: ModelCapabilities;
  settings?: ModelSettings;
  dimensions?: number | null;
  normalization?: string;
  distanceMetric?: "cosine" | "l2" | "ip";
  version?: number;
  priceInPer1k?: number;
  priceOutPer1k?: number;
  fallbackProfileId?: string | null;
  isPrimary?: boolean;
  status?: ModelStatus;
}

export interface QuotaInput {
  scene: ModelScene;
  monthlyTokens: number | null;
  monthlyCost: number | null;
  requestsPerMinute: number | null;
}

export interface AdminServiceOptions {
  repository: ModelRepository;
  gateway: ModelGatewayService;
  /** Required only when a provider stores its own encrypted key. */
  cipher?: SecretCipher;
  /** When set, provider URLs must use one of these hostnames. */
  allowedProviderHosts?: readonly string[];
  now?: () => Date;
}

/** Admin operations for providers, profiles, quotas and usage. */
export class AdminService {
  private readonly now: () => Date;

  constructor(private readonly options: AdminServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  listProviders(principal: ModelPrincipal): Promise<ModelProvider[]> {
    requireAdmin(principal);
    return this.options.repository.listProviders(principal.orgId);
  }

  async createProvider(principal: ModelPrincipal, input: ProviderInput): Promise<ModelProvider> {
    requireAdmin(principal);
    const rawSettings = normalizeSettings(input.settings);
    const baseUrl = requireText(
      input.baseUrl ?? settingString(rawSettings, "baseURL"),
      "base_url",
    );
    const apiKey = input.apiKey ?? settingString(rawSettings, "apiKey");
    const values: ProviderValues = {
      type: input.type ?? "openai_compatible",
      name: requireText(input.name, "name"),
      package: normalizeOptionalText(input.package),
      baseUrl,
      settings: withoutProviderSecrets(rawSettings),
      secretRef: input.secretRef ?? "",
      apiKeyCiphertext:
        apiKey === undefined || apiKey.trim() === "" ? "" : this.encryptKey(apiKey),
      status: input.status ?? "active",
    };
    validateProvider(values);
    this.assertProviderHost(values.baseUrl);
    return this.options.repository.createProvider(principal.orgId, values);
  }

  async updateProvider(
    principal: ModelPrincipal,
    publicId: string,
    input: ProviderInput,
  ): Promise<ModelProvider> {
    requireAdmin(principal);
    const existing = await this.providerOrThrow(principal.orgId, publicId);
    const rawSettings =
      input.settings === undefined ? existing.settings : normalizeSettings(input.settings);
    const baseUrl =
      input.baseUrl ??
      (input.settings === undefined ? undefined : settingString(rawSettings, "baseURL")) ??
      existing.baseUrl;
    const apiKey =
      input.apiKey ??
      (input.settings === undefined ? undefined : settingString(rawSettings, "apiKey"));
    const values: ProviderValues = {
      type: input.type ?? existing.type,
      name: input.name ?? existing.name,
      package: input.package === undefined ? existing.package : normalizeOptionalText(input.package),
      baseUrl,
      settings: withoutProviderSecrets(rawSettings),
      secretRef: input.secretRef ?? existing.secretRef,
      apiKeyCiphertext:
        apiKey === undefined || apiKey.trim() === ""
          ? existing.apiKeyCiphertext
          : this.encryptKey(apiKey),
      status: input.status ?? existing.status,
    };
    validateProvider(values);
    this.assertProviderHost(values.baseUrl);
    return this.options.repository.updateProvider(principal.orgId, publicId, values);
  }

  /** Draft connectivity check; nothing is stored. */
  async testProvider(
    principal: ModelPrincipal,
    input: { baseUrl?: string; apiKey?: string; model?: string },
  ): Promise<ProbeResult> {
    requireAdmin(principal);
    const baseUrl = requireText(input.baseUrl, "base_url");
    if (!isHttpUrl(baseUrl)) {
      throw new AppError("invalid_argument", 400, "invalid_base_url");
    }
    this.assertProviderHost(baseUrl);
    return this.options.gateway.probeDraft({
      baseUrl,
      apiKey: input.apiKey ?? "",
      model: requireText(input.model, "model"),
    });
  }

  async deleteProvider(principal: ModelPrincipal, publicId: string): Promise<void> {
    requireAdmin(principal);
    const provider = await this.providerOrThrow(principal.orgId, publicId);
    const profiles = await this.options.repository.listProfiles(principal.orgId);
    if (profiles.some((profile) => profile.providerId === provider.id)) {
      throw new AppError("provider_in_use", 409, "model_provider_has_profiles");
    }
    if (!(await this.options.repository.deleteProvider(principal.orgId, publicId))) {
      throw new AppError("not_found", 404, "model_provider_not_found");
    }
  }

  listProfiles(principal: ModelPrincipal): Promise<ModelProfile[]> {
    requireAdmin(principal);
    return this.options.repository.listProfiles(principal.orgId);
  }

  async createProfile(principal: ModelPrincipal, input: ProfileInput): Promise<ModelProfile> {
    requireAdmin(principal);
    if (input.providerId === undefined) {
      throw new AppError("invalid_argument", 400, "provider_id_required");
    }
    if (input.scene === undefined) {
      throw new AppError("invalid_argument", 400, "scene_required");
    }
    const model = requireText(input.model, "model");
    const values = await this.valuesOf(
      principal.orgId,
      { ...input, model, scene: input.scene },
      {
        scene: input.scene,
        model,
        name: "",
        capabilities: defaultModelCapabilities(),
        settings: {},
        dimensions: null,
        normalization: "none",
        distanceMetric: "cosine",
        version: 1,
        priceInPer1k: 0,
        priceOutPer1k: 0,
        fallbackProfileId: null,
        isPrimary: false,
        status: "active",
      },
    );
    return this.writeProfile(() => this.options.repository.createProfile(principal.orgId, values));
  }

  async updateProfile(
    principal: ModelPrincipal,
    publicId: string,
    input: ProfileInput,
  ): Promise<ModelProfile> {
    requireAdmin(principal);
    const existing = await this.profileOrThrow(principal.orgId, publicId);
    const values = await this.valuesOf(principal.orgId, input, {
      providerId: existing.providerId,
      scene: existing.scene,
      model: existing.model,
      name: existing.name,
      capabilities: existing.capabilities,
      settings: existing.settings,
      dimensions: existing.dimensions,
      normalization: existing.normalization,
      distanceMetric: existing.distanceMetric,
      version: existing.version,
      priceInPer1k: existing.priceInPer1k,
      priceOutPer1k: existing.priceOutPer1k,
      fallbackProfileId: existing.fallbackProfileId,
      isPrimary: existing.isPrimary,
      status: existing.status,
    });
    return this.writeProfile(() =>
      this.options.repository.updateProfile(principal.orgId, publicId, values),
    );
  }

  async deleteProfile(principal: ModelPrincipal, publicId: string): Promise<void> {
    requireAdmin(principal);
    await this.profileOrThrow(principal.orgId, publicId);
    if (!(await this.options.repository.deleteProfile(principal.orgId, publicId))) {
      throw new AppError("not_found", 404, "model_profile_not_found");
    }
  }

  async testProfile(principal: ModelPrincipal, publicId: string): Promise<ProbeResult> {
    requireAdmin(principal);
    await this.profileOrThrow(principal.orgId, publicId);
    return this.options.gateway.probe(principal.orgId, publicId);
  }

  listQuotas(principal: ModelPrincipal): Promise<ModelQuota[]> {
    requireAdmin(principal);
    return this.options.repository.listQuotas(principal.orgId);
  }

  putQuota(principal: ModelPrincipal, input: QuotaInput): Promise<ModelQuota> {
    requireAdmin(principal);
    if (input.monthlyTokens !== null && input.monthlyTokens < 0) {
      throw new AppError("invalid_argument", 400, "monthly_tokens_invalid");
    }
    if (input.monthlyCost !== null && input.monthlyCost < 0) {
      throw new AppError("invalid_argument", 400, "monthly_cost_invalid");
    }
    if (input.requestsPerMinute !== null && input.requestsPerMinute <= 0) {
      throw new AppError("invalid_argument", 400, "requests_per_minute_invalid");
    }
    return this.options.repository.setQuota(principal.orgId, input.scene, {
      monthlyTokens: input.monthlyTokens,
      monthlyCost: input.monthlyCost,
      requestsPerMinute: input.requestsPerMinute,
    });
  }

  usage(principal: ModelPrincipal, from?: string, to?: string): Promise<ModelUsage[]> {
    requireAdmin(principal);
    const end = to ?? this.today();
    const start = from ?? periodStart(this.now());
    if (!isDate(start) || !isDate(end)) {
      throw new AppError("invalid_argument", 400, "invalid_date");
    }
    return this.options.repository.usageRange(principal.orgId, start, end);
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10);
  }

  private async valuesOf(
    orgId: Id,
    input: ProfileInput,
    fallback: Omit<ProfileValues, "providerId"> & { providerId?: Id },
  ): Promise<ProfileValues> {
    const providerId =
      input.providerId === undefined
        ? fallback.providerId
        : (await this.providerOrThrow(orgId, input.providerId)).id;
    if (providerId === undefined) {
      throw new AppError("invalid_argument", 400, "provider_id_required");
    }

    let fallbackProfileId = fallback.fallbackProfileId;
    if (input.fallbackProfileId !== undefined) {
      if (input.fallbackProfileId === null) {
        fallbackProfileId = null;
      } else {
        const target = await this.options.repository.getProfile(orgId, input.fallbackProfileId);
        if (target === undefined) {
          throw new AppError("invalid_argument", 400, "fallback_profile_not_found");
        }
        fallbackProfileId = target.id;
      }
    }

    const values: ProfileValues = {
      providerId,
      scene: input.scene ?? fallback.scene,
      model: input.model ?? fallback.model,
      name: input.name === undefined ? fallback.name : normalizeOptionalText(input.name),
      capabilities:
        input.capabilities === undefined
          ? normalizeCapabilities(fallback.capabilities)
          : normalizeCapabilities(input.capabilities),
      settings:
        input.settings === undefined ? { ...fallback.settings } : normalizeSettings(input.settings),
      dimensions: input.dimensions === undefined ? fallback.dimensions : input.dimensions,
      normalization: input.normalization ?? fallback.normalization,
      distanceMetric: input.distanceMetric ?? fallback.distanceMetric,
      version: input.version ?? fallback.version,
      priceInPer1k: input.priceInPer1k ?? fallback.priceInPer1k,
      priceOutPer1k: input.priceOutPer1k ?? fallback.priceOutPer1k,
      fallbackProfileId,
      isPrimary: input.isPrimary ?? fallback.isPrimary,
      status: input.status ?? fallback.status,
    };
    validateProfile(values);
    return values;
  }

  /** Maps the partial unique index on active primaries to an API conflict. */
  private async writeProfile<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        (error as { code?: string }).code === "23505" &&
        (error as { constraint?: string }).constraint === "uk_model_profiles_primary"
      ) {
        throw new AppError(
          "primary_profile_conflict",
          409,
          "another_active_primary_profile_exists_for_this_scene",
        );
      }
      throw error;
    }
  }

  private encryptKey(plain: string): string {
    const cipher = this.options.cipher;
    if (cipher === undefined) {
      throw new AppError(
        "invalid_argument",
        400,
        "model_encryption_key_not_configured",
      );
    }
    return cipher.encrypt(plain);
  }

  private async providerOrThrow(orgId: Id, publicId: string): Promise<ModelProvider> {
    const provider = await this.options.repository.getProvider(orgId, publicId);
    if (provider === undefined) {
      throw new AppError("not_found", 404, "model_provider_not_found");
    }
    return provider;
  }

  private async profileOrThrow(orgId: Id, publicId: string): Promise<ModelProfile> {
    const profile = await this.options.repository.getProfile(orgId, publicId);
    if (profile === undefined) {
      throw new AppError("not_found", 404, "model_profile_not_found");
    }
    return profile;
  }

  /** SSRF guard for deployments that enable MODEL_PROVIDER_HOST_ALLOWLIST. */
  private assertProviderHost(baseUrl: string): void {
    const allowed = this.options.allowedProviderHosts;
    if (allowed === undefined || allowed.length === 0) return;
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (!allowed.includes(host)) {
      throw new AppError("invalid_argument", 400, "provider_host_not_allowed");
    }
  }
}

export function requireAdmin(principal: ModelPrincipal): void {
  if (principal.sysRole !== "sys_admin") {
    throw new AppError("permission_denied", 403, "permission_denied");
  }
}

function requireText(value: string | undefined, field: string): string {
  if (value === undefined || value.trim() === "") {
    throw new AppError("invalid_argument", 400, `${field}_required`);
  }
  return value.trim();
}

function normalizeOptionalText(value: string | undefined): string {
  if (value === undefined) return "";
  const trimmed = value.trim();
  if (trimmed.length > 128) {
    throw new AppError("invalid_argument", 400, "text_too_long");
  }
  return trimmed;
}

function normalizeSettings(value: ModelSettings | undefined): ModelSettings {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("invalid_argument", 400, "settings_must_be_object");
  }
  return { ...value };
}

function settingString(settings: ModelSettings, key: string): string | undefined {
  const value = settings[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, `${key}_must_be_string`);
  }
  return value;
}

function withoutProviderSecrets(settings: ModelSettings): ModelSettings {
  const rest = { ...settings };
  delete rest.baseURL;
  delete rest.apiKey;
  return rest;
}

function normalizeCapabilities(value: ModelCapabilities | undefined): ModelCapabilities {
  if (value === undefined) return defaultModelCapabilities();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("invalid_argument", 400, "invalid_capabilities");
  }
  return {
    input:
      value.input === undefined
        ? ["text"]
        : normalizeModalities(value.input, "capabilities.input"),
    output:
      value.output === undefined
        ? ["text"]
        : normalizeModalities(value.output, "capabilities.output"),
  };
}

function normalizeModalities(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new AppError("invalid_argument", 400, `invalid_${field}`);
  }
  return [...new Set(value.map((item) => (item as string).trim()))];
}

function validateProvider(values: ProviderValues): void {
  if (!(PROVIDER_TYPES as readonly string[]).includes(values.type)) {
    throw new AppError("invalid_argument", 400, "invalid_provider_type");
  }
  if (values.status !== "active" && values.status !== "disabled") {
    throw new AppError("invalid_argument", 400, "invalid_status");
  }
  if (!isHttpUrl(values.baseUrl)) {
    throw new AppError("invalid_argument", 400, "invalid_base_url");
  }
  if (!isAllowedSecretRef(values.secretRef)) {
    throw new AppError("invalid_argument", 400, "secret_ref_must_start_with_MODEL_");
  }
}

function validateProfile(values: ProfileValues): void {
  if (!(MODEL_SCENES as readonly string[]).includes(values.scene)) {
    throw new AppError("invalid_argument", 400, "invalid_scene");
  }
  if (values.model.trim() === "") {
    throw new AppError("invalid_argument", 400, "model_required");
  }
  normalizeCapabilities(values.capabilities);
  normalizeSettings(values.settings);
  if (!(values.distanceMetric === "cosine" || values.distanceMetric === "l2" || values.distanceMetric === "ip")) {
    throw new AppError("invalid_argument", 400, "invalid_distance_metric");
  }
  if (values.version <= 0) {
    throw new AppError("invalid_argument", 400, "invalid_version");
  }
  if (values.priceInPer1k < 0 || values.priceOutPer1k < 0) {
    throw new AppError("invalid_argument", 400, "invalid_price");
  }
  try {
    assertProfileDimensions(values);
  } catch {
    throw new AppError("invalid_argument", 400, "dimensions_required");
  }
}

function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}
