import type { LoginResponse, MeResponse, PublicLoginSettingsResponse } from "@corekg/contracts";
import useLocalStore from "@/stores/local";

export function getToken(): string | null {
  return useLocalStore.getState().token || null;
}

export function setToken(token: string | null): void {
  const store = useLocalStore.getState();
  if (token === null) {
    store.setLogout();
  } else {
    store.setLogin({ token });
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type LoadFailure =
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "error"; message: string };

/** 把加载失败的异常分成 401 / 403 / 其它，页面据此决定重登、无权限还是可重试。 */
export function classifyLoadFailure(caught: unknown, fallback = "加载失败"): LoadFailure {
  if (caught instanceof ApiError) {
    if (caught.status === 401) {
      return { kind: "unauthorized" };
    }
    if (caught.status === 403) {
      return { kind: "forbidden" };
    }
    return { kind: "error", message: caught.message };
  }
  return { kind: "error", message: fallback };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const response = await fetch(path, {
    ...init,
    headers: {
      // Fastify rejects an application/json body that is absent, e.g. POST .../test.
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...init.headers,
    },
  });
  if (response.status === 204) {
    return undefined as T;
  }
  const body = (await response.json().catch(() => null)) as
    | { message?: string; code?: string }
    | null;
  if (!response.ok) {
    throw new ApiError(response.status, body?.code ?? "error", body?.message ?? "请求失败");
  }
  return body as T;
}

function post<T>(path: string, payload?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
}

export function loginWithPassword(input: {
  username: string;
  password: string;
  domain_name?: string;
}): Promise<LoginResponse> {
  return post("/v3/auth/login/password", input);
}

export function loginWithEmailCode(input: {
  email: string;
  code: string;
  domain_name?: string;
}): Promise<LoginResponse> {
  return post("/v3/auth/login/email-code", input);
}

export function chooseUin(input: {
  user_id: string;
  refresh_token: string;
  uin_id: string;
}): Promise<LoginResponse> {
  return post("/v3/auth/choose-uin", input);
}

export function fetchMe(): Promise<MeResponse> {
  return request("/v3/auth/me");
}

export function fetchPublicSettings(domainName: string): Promise<PublicLoginSettingsResponse> {
  return request(`/v3/auth/settings?domain_name=${encodeURIComponent(domainName)}`);
}

export function fetchBootstrapStatus(): Promise<{ initialized: boolean; login_url: string | null }> {
  return request("/v3/bootstrap/status");
}

export function bootstrap(input: {
  org_name: string;
  admin_email: string;
  admin_password: string;
  admin_name?: string;
  domain_name?: string;
}): Promise<void> {
  return post("/v3/bootstrap", input);
}

export function logout(): Promise<void> {
  return post("/v3/auth/logout");
}

export interface LoginSettingRow {
  id: string;
  domainName: string;
  path: string | null;
  isEnableWechat: boolean;
  isEnableWechatcom: boolean;
  isEnablePhone: boolean;
  isEnableEmail: boolean;
  isEnablePassword: boolean;
  title: string | null;
  imageUrl: string | null;
  appId: string | null;
  appIdCom: string | null;
  agentId: string | null;
  allowRegister: boolean;
  loginUrl: string | null;
  githubClientId: string | null;
  status: string;
  hasWechatWebSecret: boolean;
  hasWechatComSecret: boolean;
  hasGithubClientSecret: boolean;
  hasWechatToken: boolean;
  hasWechatAesKey: boolean;
}

export function listLoginSettings(): Promise<{ items: LoginSettingRow[] }> {
  return request("/v3/admin/login-settings");
}

export function createLoginSetting(input: Record<string, unknown>): Promise<LoginSettingRow> {
  return post("/v3/admin/login-settings", input);
}

export function updateLoginSetting(
  id: string,
  input: Record<string, unknown>,
): Promise<LoginSettingRow> {
  return request(`/v3/admin/login-settings/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteLoginSetting(id: string): Promise<void> {
  return request(`/v3/admin/login-settings/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface JwtSettingRow {
  issuer: string;
  expireSeconds: number;
  audience: string;
  status: string;
}

export function listJwtSettings(): Promise<{ items: JwtSettingRow[] }> {
  return request("/v3/admin/jwt-settings");
}

export function upsertJwtSetting(input: {
  issuer: string;
  expire_seconds: number;
  status?: string;
}): Promise<JwtSettingRow> {
  return post("/v3/admin/jwt-settings", input);
}

export function rotateJwtSetting(issuer: string): Promise<{ secret: string }> {
  return post(`/v3/admin/jwt-settings/${encodeURIComponent(issuer)}/rotate`);
}

export interface IntegrationRow {
  kind: string;
  config: Record<string, unknown>;
  status: string;
}

export function listIntegrations(): Promise<{ items: IntegrationRow[] }> {
  return request("/v3/admin/integrations");
}

export function upsertIntegration(
  kind: string,
  config: Record<string, unknown>,
): Promise<IntegrationRow> {
  return request(`/v3/admin/integrations/${encodeURIComponent(kind)}`, {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export interface ModelProviderRow {
  id: string;
  type: string;
  name: string;
  package: string;
  base_url: string;
  settings: Record<string, unknown>;
  secret_ref: string;
  has_api_key?: boolean;
  status: string;
}

export interface ModelProfileRow {
  id: string;
  provider_id: string;
  scene: string;
  model: string;
  name: string;
  capabilities: { input: string[]; output: string[] };
  settings: Record<string, unknown>;
  dimensions: number | null;
  version: number;
  price_in_per_1k: number;
  price_out_per_1k: number;
  fallback_profile_id: string | null;
  is_primary: boolean;
  status: string;
}

export interface ModelQuotaRow {
  scene: string;
  monthly_tokens: number | null;
  monthly_cost: number | null;
  requests_per_minute: number | null;
  enabled: boolean;
}

export interface ModelUsageRow {
  profile_id: string;
  period_start: string;
  calls: number;
  tokens_in: number;
  tokens_out: number;
  cost: number;
}

export function listModelProviders(): Promise<{ items: ModelProviderRow[] }> {
  return request("/v3/models/providers");
}

export function createModelProvider(input: {
  name: string;
  type?: string;
  package?: string;
  base_url?: string;
  settings?: Record<string, unknown>;
  secret_ref?: string;
  api_key?: string;
}): Promise<ModelProviderRow> {
  return post("/v3/models/providers", input);
}

export function deleteModelProvider(id: string): Promise<void> {
  return request(`/v3/models/providers/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function listModelProfiles(): Promise<{ items: ModelProfileRow[] }> {
  return request("/v3/models/profiles");
}

export function createModelProfile(input: {
  provider_id: string;
  scene: string;
  model: string;
  name?: string;
  capabilities?: { input: string[]; output: string[] };
  settings?: Record<string, unknown>;
  dimensions?: number | null;
  price_in_per_1k?: number;
  price_out_per_1k?: number;
  is_primary?: boolean;
}): Promise<ModelProfileRow> {
  return post("/v3/models/profiles", input);
}

export function deleteModelProfile(id: string): Promise<void> {
  return request(`/v3/models/profiles/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function testModelProfile(id: string): Promise<{ ok: boolean; latency_ms: number; error?: string }> {
  return post(`/v3/models/profiles/${encodeURIComponent(id)}/test`);
}

export function listModelQuotas(): Promise<{ items: ModelQuotaRow[] }> {
  return request("/v3/models/quotas");
}

export function putModelQuota(input: {
  scene: string;
  monthly_tokens: number | null;
  monthly_cost: number | null;
  requests_per_minute: number | null;
}): Promise<ModelQuotaRow> {
  return request("/v3/models/quotas", { method: "PUT", body: JSON.stringify(input) });
}

export function listModelUsage(): Promise<{ items: ModelUsageRow[] }> {
  return request("/v3/models/usage");
}
