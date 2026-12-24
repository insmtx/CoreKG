import type {
  ModelProfile,
  ModelProvider,
  ModelQuota,
  ModelUsage,
} from "../domain/model.js";

export function providerDto(provider: ModelProvider) {
  return {
    id: provider.publicId,
    type: provider.type,
    name: provider.name,
    package: provider.package,
    base_url: provider.baseUrl,
    settings: provider.settings,
    secret_ref: provider.secretRef,
    has_api_key: provider.apiKeyCiphertext !== "",
    status: provider.status,
    created_at: provider.createdAt.toISOString(),
    updated_at: provider.updatedAt.toISOString(),
  };
}

export function profileDto(profile: ModelProfile, providers: readonly ModelProvider[], profiles: readonly ModelProfile[]) {
  return {
    id: profile.publicId,
    provider_id:
      providers.find((provider) => provider.id === profile.providerId)?.publicId ?? "",
    scene: profile.scene,
    model: profile.model,
    name: profile.name,
    capabilities: profile.capabilities,
    settings: profile.settings,
    dimensions: profile.dimensions,
    normalization: profile.normalization,
    distance_metric: profile.distanceMetric,
    version: profile.version,
    price_in_per_1k: profile.priceInPer1k,
    price_out_per_1k: profile.priceOutPer1k,
    fallback_profile_id:
      profiles.find((candidate) => candidate.id === profile.fallbackProfileId)?.publicId ?? null,
    is_primary: profile.isPrimary,
    status: profile.status,
    created_at: profile.createdAt.toISOString(),
    updated_at: profile.updatedAt.toISOString(),
  };
}

export function quotaDto(quota: ModelQuota) {
  return {
    scene: quota.scene,
    monthly_tokens: quota.monthlyTokens,
    monthly_cost: quota.monthlyCost,
    requests_per_minute: quota.requestsPerMinute,
    enabled: quota.enabled,
    updated_at: quota.updatedAt.toISOString(),
  };
}

export function usageDto(usage: ModelUsage, profiles: readonly ModelProfile[]) {
  return {
    profile_id:
      profiles.find((profile) => profile.id === usage.profileId)?.publicId ?? "",
    period_start: usage.periodStart,
    calls: usage.calls,
    tokens_in: usage.tokensIn,
    tokens_out: usage.tokensOut,
    cost: usage.cost,
    updated_at: usage.updatedAt.toISOString(),
  };
}
