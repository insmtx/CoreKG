import { AppError, type AppServer } from "@corekg/framework";
import type {
  AdminService,
  ProfileInput,
  ProviderInput,
  QuotaInput,
} from "../application/admin-service.js";
import type { ModelProviderType, ModelScene } from "../domain/model.js";
import type { ModelAuthenticator } from "./authentication.js";
import { profileDto, providerDto, quotaDto, usageDto } from "./dto.js";

export interface ModelRouteDeps {
  admin: AdminService;
  authenticator: ModelAuthenticator;
}

export function registerModelRoutes(app: AppServer, deps: ModelRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.get("/v3/models/providers", { preHandler: authenticate }, async (request) => {
    const providers = await deps.admin.listProviders(principalOf(request));
    return { items: providers.map(providerDto) };
  });

  app.post("/v3/models/providers", { preHandler: authenticate }, async (request) => {
    const body = objectOf(request.body);
    const provider = await deps.admin.createProvider(principalOf(request), {
      ...optionalField("type", stringValue(body.type) as ModelProviderType | undefined),
      name: requiredString(body, "name"),
      ...optionalField("package", stringValue(body.package)),
      ...optionalField("baseUrl", stringValue(body.base_url)),
      ...optionalField("settings", objectValue(body.settings, "settings")),
      ...optionalField("secretRef", stringValue(body.secret_ref)),
      ...optionalField("apiKey", stringValue(body.api_key)),
    });
    return providerDto(provider);
  });

  app.post("/v3/models/providers/test", { preHandler: authenticate }, async (request) => {
    const body = objectOf(request.body);
    const result = await deps.admin.testProvider(principalOf(request), {
      ...optionalField("baseUrl", stringValue(body.base_url)),
      ...optionalField("apiKey", stringValue(body.api_key)),
      ...optionalField("model", stringValue(body.model)),
    });
    return {
      ok: result.ok,
      latency_ms: result.latencyMs,
      ...(result.error === undefined ? {} : { error: result.error }),
    };
  });

  app.patch("/v3/models/providers/:id", { preHandler: authenticate }, async (request) => {
    const body = objectOf(request.body);
    const { id } = request.params as { id: string };
    const input: ProviderInput = {};
    assignString(body, "name", (value) => (input.name = value));
    assignString(body, "base_url", (value) => (input.baseUrl = value));
    assignString(body, "secret_ref", (value) => (input.secretRef = value));
    assignString(body, "api_key", (value) => (input.apiKey = value));
    assignString(body, "type", (value) => (input.type = value as ModelProviderType));
    assignString(body, "package", (value) => (input.package = value));
    const settings = objectValue(body.settings, "settings");
    if (settings !== undefined) {
      input.settings = settings;
    }
    assignString(body, "status", (value) => {
      input.status = value as NonNullable<ProviderInput["status"]>;
    });
    const provider = await deps.admin.updateProvider(principalOf(request), id, input);
    return providerDto(provider);
  });

  app.delete("/v3/models/providers/:id", { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await deps.admin.deleteProvider(principalOf(request), id);
    return reply.status(204).send();
  });

  app.get("/v3/models/profiles", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const [profiles, providers] = await Promise.all([
      deps.admin.listProfiles(principal),
      deps.admin.listProviders(principal),
    ]);
    return { items: profiles.map((profile) => profileDto(profile, providers, profiles)) };
  });

  app.post("/v3/models/profiles", { preHandler: authenticate }, async (request) => {
    const body = objectOf(request.body);
    const input = profileInput(body, false) as ProfileInput;
    const principal = principalOf(request);
    const [profile, providers, profiles] = await Promise.all([
      deps.admin.createProfile(principal, input),
      deps.admin.listProviders(principal),
      deps.admin.listProfiles(principal),
    ]);
    return profileDto(profile, providers, profiles);
  });

  app.patch("/v3/models/profiles/:id", { preHandler: authenticate }, async (request) => {
    const body = objectOf(request.body);
    const { id } = request.params as { id: string };
    const principal = principalOf(request);
    const [profile, providers, profiles] = await Promise.all([
      deps.admin.updateProfile(principal, id, profileInput(body, true)),
      deps.admin.listProviders(principal),
      deps.admin.listProfiles(principal),
    ]);
    return profileDto(profile, providers, profiles);
  });

  app.delete("/v3/models/profiles/:id", { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await deps.admin.deleteProfile(principalOf(request), id);
    return reply.status(204).send();
  });

  app.post(
    "/v3/models/profiles/:id/test",
    { preHandler: authenticate },
    async (request) => {
      const { id } = request.params as { id: string };
      const result = await deps.admin.testProfile(principalOf(request), id);
      return {
        ok: result.ok,
        latency_ms: result.latencyMs,
        ...(result.error === undefined ? {} : { error: result.error }),
      };
    },
  );

  app.get("/v3/models/quotas", { preHandler: authenticate }, async (request) => {
    const quotas = await deps.admin.listQuotas(principalOf(request));
    return { items: quotas.map(quotaDto) };
  });

  app.put("/v3/models/quotas", { preHandler: authenticate }, async (request) => {
    const body = objectOf(request.body);
    const scene = stringValue(body.scene);
    if (scene === undefined) {
      throw new AppError("invalid_argument", 400, "scene_required");
    }
    const input: QuotaInput = {
      scene: scene as ModelScene,
      monthlyTokens: nullableNumber(body.monthly_tokens),
      monthlyCost: nullableNumber(body.monthly_cost),
      requestsPerMinute: nullableInteger(body.requests_per_minute),
    };
    const quota = await deps.admin.putQuota(principalOf(request), input);
    return quotaDto(quota);
  });

  app.get("/v3/models/usage", { preHandler: authenticate }, async (request) => {
    const query = objectOf(request.query);
    const principal = principalOf(request);
    const [usage, profiles] = await Promise.all([
      deps.admin.usage(principal, stringValue(query.from), stringValue(query.to)),
      deps.admin.listProfiles(principal),
    ]);
    return { items: usage.map((row) => usageDto(row, profiles)) };
  });
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("invalid_argument", 400, "expected a JSON object");
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, "expected a string");
  }
  return value;
}

function objectValue(
  value: unknown,
  field: string,
): Record<string, unknown> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new AppError("invalid_argument", 400, `${field}_must_be_object`);
  }
  return value as Record<string, unknown>;
}

function nullableNumber(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new AppError("invalid_argument", 400, "expected a number");
  }
  return value;
}

function nullableInteger(value: unknown): number | null {
  const parsed = nullableNumber(value);
  if (parsed !== null && !Number.isInteger(parsed)) {
    throw new AppError("invalid_argument", 400, "expected an integer");
  }
  return parsed;
}

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = stringValue(body[field]);
  if (value === undefined || value.trim() === "") {
    throw new AppError("invalid_argument", 400, `${field}_required`);
  }
  return value;
}

function optionalField<T>(field: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [field]: value };
}

function assignString(
  body: Record<string, unknown>,
  field: string,
  assign: (value: string) => void,
): void {
  const value = body[field];
  if (value === undefined) {
    return;
  }
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, `${field}_must_be_string`);
  }
  assign(value);
}

function profileInput(body: Record<string, unknown>, partial: boolean): ProfileInput {
  const input: ProfileInput = {};
  if (!partial || body.provider_id !== undefined) {
    const providerId = stringValue(body.provider_id);
    if (providerId === undefined) {
      throw new AppError("invalid_argument", 400, "provider_id_required");
    }
    input.providerId = providerId;
  }
  if (!partial || body.scene !== undefined) {
    const scene = stringValue(body.scene);
    if (scene === undefined) {
      throw new AppError("invalid_argument", 400, "scene_required");
    }
    input.scene = scene as ModelScene;
  }
  if (!partial || body.model !== undefined) {
    const model = stringValue(body.model);
    if (model === undefined) {
      throw new AppError("invalid_argument", 400, "model_required");
    }
    input.model = model;
  }
  assignString(body, "name", (value) => (input.name = value));
  const capabilities = objectValue(body.capabilities, "capabilities");
  if (capabilities !== undefined) {
    input.capabilities = capabilities as unknown as NonNullable<ProfileInput["capabilities"]>;
  }
  const settings = objectValue(body.settings, "settings");
  if (settings !== undefined) {
    input.settings = settings;
  }
  assignString(body, "normalization", (value) => (input.normalization = value));
  assignString(body, "distance_metric", (value) => {
    input.distanceMetric = value as NonNullable<ProfileInput["distanceMetric"]>;
  });
  assignString(body, "status", (value) => {
    input.status = value as NonNullable<ProfileInput["status"]>;
  });
  if (body.dimensions !== undefined) {
    input.dimensions = body.dimensions === null ? null : nullableInteger(body.dimensions);
  }
  if (body.version !== undefined) {
    const version = nullableInteger(body.version);
    if (version !== null) {
      input.version = version;
    }
  }
  if (body.price_in_per_1k !== undefined) {
    const price = nullableNumber(body.price_in_per_1k);
    if (price !== null) {
      input.priceInPer1k = price;
    }
  }
  if (body.price_out_per_1k !== undefined) {
    const price = nullableNumber(body.price_out_per_1k);
    if (price !== null) {
      input.priceOutPer1k = price;
    }
  }
  if (body.fallback_profile_id !== undefined) {
    const fallback =
      body.fallback_profile_id === null
        ? null
        : (stringValue(body.fallback_profile_id) ?? undefined);
    if (fallback !== undefined) {
      input.fallbackProfileId = fallback;
    }
  }
  if (body.is_primary !== undefined) {
    if (typeof body.is_primary !== "boolean") {
      throw new AppError("invalid_argument", 400, "is_primary_must_be_boolean");
    }
    input.isPrimary = body.is_primary;
  }
  return input;
}
