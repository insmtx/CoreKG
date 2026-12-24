import { createId, type Db } from "@corekg/framework";
import { sql, type RawBuilder } from "kysely";
import type { Id } from "@corekg/shared";
import type {
  ModelProfile,
  ModelProvider,
  ModelQuota,
  ModelScene,
  ModelUsage,
  UsageTotals,
} from "../domain/model.js";
import type {
  ModelRepository,
  NewModelCall,
  ProfileValues,
  ProviderValues,
} from "../application/ports.js";

interface ProviderRow {
  id: string;
  public_id: string;
  org_id: string;
  type: ModelProvider["type"];
  name: string;
  package: string;
  base_url: string;
  settings: ModelProvider["settings"];
  secret_ref: string;
  api_key_ciphertext: string;
  status: ModelProvider["status"];
  created_at: Date;
  updated_at: Date;
}

interface ProfileRow {
  id: string;
  public_id: string;
  org_id: string;
  provider_id: string;
  scene: ModelProfile["scene"];
  model: string;
  name: string;
  capabilities: ModelProfile["capabilities"];
  settings: ModelProfile["settings"];
  dimensions: number | null;
  normalization: string;
  distance_metric: ModelProfile["distanceMetric"];
  version: number;
  price_in_per_1k: string;
  price_out_per_1k: string;
  fallback_profile_id: string | null;
  is_primary: boolean;
  status: ModelProfile["status"];
  created_at: Date;
  updated_at: Date;
}

interface UsageRow {
  org_id: string;
  profile_id: string;
  period_start: string;
  calls: string;
  tokens_in: string;
  tokens_out: string;
  cost: string;
  updated_at: Date;
}

interface QuotaRow {
  org_id: string;
  scene: ModelQuota["scene"];
  monthly_tokens: string | null;
  monthly_cost: string | null;
  requests_per_minute: number | null;
  enabled: boolean;
  updated_at: Date;
}

export class PostgresModelRepository implements ModelRepository {
  constructor(private readonly db: Db) {}

  async listProviders(orgId: Id): Promise<ModelProvider[]> {
    const result = await sql<ProviderRow>`
      select * from model_providers where org_id = ${orgId} order by id asc
    `.execute(this.db);
    return result.rows.map(toProvider);
  }

  async getProvider(orgId: Id, publicId: string): Promise<ModelProvider | undefined> {
    const result = await sql<ProviderRow>`
      select * from model_providers where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : toProvider(result.rows[0]);
  }

  async getProviderById(orgId: Id, id: Id): Promise<ModelProvider | undefined> {
    const result = await sql<ProviderRow>`
      select * from model_providers where org_id = ${orgId} and id = ${id}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : toProvider(result.rows[0]);
  }

  async createProvider(orgId: Id, values: ProviderValues): Promise<ModelProvider> {
    const result = await sql<ProviderRow>`
      insert into model_providers (
        public_id, org_id, type, name, package, base_url, settings, secret_ref,
        api_key_ciphertext, status
      ) values (
        ${createId()}, ${orgId}, ${values.type}, ${values.name}, ${values.package},
        ${values.baseUrl}, ${JSON.stringify(values.settings)}::jsonb, ${values.secretRef},
        ${values.apiKeyCiphertext}, ${values.status}
      )
      returning *
    `.execute(this.db);
    return toProvider(result.rows[0]!);
  }

  async updateProvider(
    orgId: Id,
    publicId: string,
    values: ProviderValues,
  ): Promise<ModelProvider> {
    const result = await sql<ProviderRow>`
      update model_providers set
        type = ${values.type},
        name = ${values.name},
        package = ${values.package},
        base_url = ${values.baseUrl},
        settings = ${JSON.stringify(values.settings)}::jsonb,
        secret_ref = ${values.secretRef},
        api_key_ciphertext = ${values.apiKeyCiphertext},
        status = ${values.status},
        updated_at = now()
      where org_id = ${orgId} and public_id = ${publicId}
      returning *
    `.execute(this.db);
    return toProvider(result.rows[0]!);
  }

  async deleteProvider(orgId: Id, publicId: string): Promise<boolean> {
    const result = await sql`
      delete from model_providers where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    return (result.numAffectedRows ?? 0n) > 0n;
  }

  async listProfiles(orgId: Id): Promise<ModelProfile[]> {
    const result = await sql<ProfileRow>`
      select * from model_profiles where org_id = ${orgId} order by scene asc, id asc
    `.execute(this.db);
    return result.rows.map(toProfile);
  }

  async getProfile(orgId: Id, publicId: string): Promise<ModelProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from model_profiles where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : toProfile(result.rows[0]);
  }

  async getProfileById(orgId: Id, id: Id): Promise<ModelProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from model_profiles where org_id = ${orgId} and id = ${id}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : toProfile(result.rows[0]);
  }

  async primaryProfile(orgId: Id, scene: ModelScene): Promise<ModelProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from model_profiles
      where org_id = ${orgId} and scene = ${scene} and is_primary and status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : toProfile(result.rows[0]);
  }

  async createProfile(orgId: Id, values: ProfileValues): Promise<ModelProfile> {
    const result = await sql<ProfileRow>`
      insert into model_profiles (
        public_id, org_id, provider_id, scene, model, name, capabilities, settings,
        dimensions, normalization, distance_metric, version, price_in_per_1k,
        price_out_per_1k, fallback_profile_id, is_primary, status
      ) values (
        ${createId()}, ${orgId}, ${values.providerId}, ${values.scene}, ${values.model},
        ${values.name}, ${JSON.stringify(values.capabilities)}::jsonb,
        ${JSON.stringify(values.settings)}::jsonb, ${values.dimensions},
        ${values.normalization}, ${values.distanceMetric},
        ${values.version}, ${values.priceInPer1k}, ${values.priceOutPer1k},
        ${values.fallbackProfileId}, ${values.isPrimary}, ${values.status}
      )
      returning *
    `.execute(this.db);
    return toProfile(result.rows[0]!);
  }

  async updateProfile(
    orgId: Id,
    publicId: string,
    values: ProfileValues,
  ): Promise<ModelProfile> {
    const result = await sql<ProfileRow>`
      update model_profiles set
        provider_id = ${values.providerId},
        scene = ${values.scene},
        model = ${values.model},
        name = ${values.name},
        capabilities = ${JSON.stringify(values.capabilities)}::jsonb,
        settings = ${JSON.stringify(values.settings)}::jsonb,
        dimensions = ${values.dimensions},
        normalization = ${values.normalization},
        distance_metric = ${values.distanceMetric},
        version = ${values.version},
        price_in_per_1k = ${values.priceInPer1k},
        price_out_per_1k = ${values.priceOutPer1k},
        fallback_profile_id = ${values.fallbackProfileId},
        is_primary = ${values.isPrimary},
        status = ${values.status},
        updated_at = now()
      where org_id = ${orgId} and public_id = ${publicId}
      returning *
    `.execute(this.db);
    return toProfile(result.rows[0]!);
  }

  async deleteProfile(orgId: Id, publicId: string): Promise<boolean> {
    const result = await sql`
      delete from model_profiles where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    return (result.numAffectedRows ?? 0n) > 0n;
  }

  async recordCalls(calls: readonly NewModelCall[]): Promise<void> {
    if (calls.length === 0) {
      return;
    }
    const rows = calls.map(
      (call) => sql`(
        ${call.orgId}, ${call.profileId}, ${call.model}, ${call.scene},
        ${call.tokensIn}, ${call.tokensOut}, ${call.latencyMs}, ${call.status},
        ${call.fallback}, ${call.error}, ${call.cost}, ${call.traceId}
      )`,
    );
    await sql`
      insert into model_calls (
        org_id, profile_id, model, scene, tokens_in, tokens_out, latency_ms,
        status, fallback, error, cost, trace_id
      ) values ${sql.join(rows)}
    `.execute(this.db);
  }

  async addUsage(
    orgId: Id,
    profileId: Id,
    period: string,
    delta: UsageTotals & { calls: number },
  ): Promise<void> {
    await sql`
      insert into model_usage (
        org_id, profile_id, period_start, calls, tokens_in, tokens_out, cost
      ) values (
        ${orgId}, ${profileId}, ${period}, ${delta.calls}, ${delta.tokensIn},
        ${delta.tokensOut}, ${delta.cost}
      )
      on conflict (org_id, profile_id, period_start) do update set
        calls = model_usage.calls + excluded.calls,
        tokens_in = model_usage.tokens_in + excluded.tokens_in,
        tokens_out = model_usage.tokens_out + excluded.tokens_out,
        cost = model_usage.cost + excluded.cost,
        updated_at = now()
    `.execute(this.db);
  }

  async usageFor(orgId: Id, profileId: Id, period: string): Promise<UsageTotals> {
    const result = await usageTotals(
      this.db,
      sql`
        select
          coalesce(sum(tokens_in), 0) as tokens_in,
          coalesce(sum(tokens_out), 0) as tokens_out,
          coalesce(sum(cost), 0) as cost
        from model_usage
        where org_id = ${orgId} and profile_id = ${profileId} and period_start = ${period}
      `,
    );
    return result;
  }

  async sceneUsage(orgId: Id, scene: ModelScene, period: string): Promise<UsageTotals> {
    return usageTotals(
      this.db,
      sql`
        select
          coalesce(sum(u.tokens_in), 0) as tokens_in,
          coalesce(sum(u.tokens_out), 0) as tokens_out,
          coalesce(sum(u.cost), 0) as cost
        from model_usage u
        join model_profiles p on p.id = u.profile_id
        where u.org_id = ${orgId} and p.scene = ${scene} and u.period_start = ${period}
      `,
    );
  }

  async usageRange(orgId: Id, from: string, to: string): Promise<ModelUsage[]> {
    const result = await sql<UsageRow>`
      select * from model_usage
      where org_id = ${orgId} and period_start between ${from} and ${to}
      order by period_start asc, profile_id asc
    `.execute(this.db);
    return result.rows.map((row) => ({
      orgId: Number(row.org_id),
      profileId: Number(row.profile_id),
      periodStart: row.period_start,
      calls: Number(row.calls),
      tokensIn: Number(row.tokens_in),
      tokensOut: Number(row.tokens_out),
      cost: Number(row.cost),
      updatedAt: row.updated_at,
    }));
  }

  async getQuota(orgId: Id, scene: ModelScene): Promise<ModelQuota | undefined> {
    const result = await sql<QuotaRow>`
      select * from model_quotas where org_id = ${orgId} and scene = ${scene}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : toQuota(result.rows[0]);
  }

  async listQuotas(orgId: Id): Promise<ModelQuota[]> {
    const result = await sql<QuotaRow>`
      select * from model_quotas where org_id = ${orgId} order by scene asc
    `.execute(this.db);
    return result.rows.map(toQuota);
  }

  async setQuota(
    orgId: Id,
    scene: ModelScene,
    limits: {
      monthlyTokens: number | null;
      monthlyCost: number | null;
      requestsPerMinute: number | null;
    },
  ): Promise<ModelQuota> {
    const result = await sql<QuotaRow>`
      insert into model_quotas (org_id, scene, monthly_tokens, monthly_cost, requests_per_minute)
      values (${orgId}, ${scene}, ${limits.monthlyTokens}, ${limits.monthlyCost}, ${limits.requestsPerMinute})
      on conflict (org_id, scene) do update set
        monthly_tokens = excluded.monthly_tokens,
        monthly_cost = excluded.monthly_cost,
        requests_per_minute = excluded.requests_per_minute,
        updated_at = now()
      returning *
    `.execute(this.db);
    return toQuota(result.rows[0]!);
  }
}

async function usageTotals(db: Db, query: RawBuilder<unknown>): Promise<UsageTotals> {
  const result = await query.execute(db);
  const row = result.rows[0] as
    | { tokens_in: string; tokens_out: string; cost: string }
    | undefined;
  return {
    tokensIn: Number(row?.tokens_in ?? 0),
    tokensOut: Number(row?.tokens_out ?? 0),
    cost: Number(row?.cost ?? 0),
  };
}

function toProvider(row: ProviderRow): ModelProvider {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    type: row.type,
    name: row.name,
    package: row.package ?? "",
    baseUrl: row.base_url,
    settings: (row.settings ?? {}) as ModelProvider["settings"],
    secretRef: row.secret_ref,
    apiKeyCiphertext: row.api_key_ciphertext,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toProfile(row: ProfileRow): ModelProfile {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    providerId: Number(row.provider_id),
    scene: row.scene,
    model: row.model,
    name: row.name ?? "",
    capabilities: (row.capabilities ?? { input: ["text"], output: ["text"] }) as ModelProfile["capabilities"],
    settings: (row.settings ?? {}) as ModelProfile["settings"],
    dimensions: row.dimensions,
    normalization: row.normalization,
    distanceMetric: row.distance_metric,
    version: row.version,
    priceInPer1k: Number(row.price_in_per_1k),
    priceOutPer1k: Number(row.price_out_per_1k),
    fallbackProfileId:
      row.fallback_profile_id === null ? null : Number(row.fallback_profile_id),
    isPrimary: row.is_primary,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toQuota(row: QuotaRow): ModelQuota {
  return {
    orgId: Number(row.org_id),
    scene: row.scene,
    monthlyTokens: row.monthly_tokens === null ? null : Number(row.monthly_tokens),
    monthlyCost: row.monthly_cost === null ? null : Number(row.monthly_cost),
    requestsPerMinute: row.requests_per_minute,
    enabled: row.enabled,
    updatedAt: row.updated_at,
  };
}
