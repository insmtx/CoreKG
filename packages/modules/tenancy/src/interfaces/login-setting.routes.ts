import { AppError, type AppServer } from "@corekg/framework";
import type { LoginSettingInput } from "../application/dto.js";
import type { LoginSettingService } from "../application/login-setting-service.js";
import type { IntegrationKind } from "../domain/login-setting.js";
import type { createAuthenticator } from "./authentication.js";
import {
  optionalBoolean,
  optionalInteger,
  optionalNullableString,
  optionalString,
  queryString,
  requireObject,
  requireString,
} from "./http-input.js";

export interface LoginSettingRouteDeps {
  settings: LoginSettingService;
  authenticator: ReturnType<typeof createAuthenticator>;
}

export function registerLoginSettingRoutes(app: AppServer, deps: LoginSettingRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const admin = { preHandler: authenticate };

  app.get("/v3/auth/settings", async (request) => {
    const query = requireObject(request.query);
    return deps.settings.publicSettings(
      queryString(query, "domain_name") ?? "localhost",
      queryString(query, "path"),
    );
  });

  app.get("/v3/admin/login-settings", admin, async (request) => {
    return { items: await deps.settings.list(principalOf(request)) };
  });

  app.post("/v3/admin/login-settings", admin, async (request) => {
    const body = requireObject(request.body);
    const input = loginSettingInput(body);
    return deps.settings.create(principalOf(request), {
      ...input,
      domainName: requireString(body, "domain_name"),
    });
  });

  app.patch("/v3/admin/login-settings/:id", admin, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    return deps.settings.update(principalOf(request), id, loginSettingInput(body));
  });

  app.delete("/v3/admin/login-settings/:id", admin, async (request, reply) => {
    const { id } = request.params as { id: string };
    await deps.settings.remove(principalOf(request), id);
    return reply.status(204).send();
  });

  app.get("/v3/admin/jwt-settings", admin, async (request) => {
    return { items: await deps.settings.listJwt(principalOf(request)) };
  });

  app.post("/v3/admin/jwt-settings", admin, async (request) => {
    const body = requireObject(request.body);
    const secret = optionalString(body, "secret");
    const status = readStatus(body);
    return deps.settings.upsertJwt(principalOf(request), {
      issuer: requireString(body, "issuer"),
      expireSeconds: optionalInteger(body, "expire_seconds") ?? 1728000,
      ...(secret === undefined ? {} : { secret }),
      ...(status === undefined ? {} : { status }),
    });
  });

  app.patch("/v3/admin/jwt-settings/:issuer", admin, async (request) => {
    const { issuer } = request.params as { issuer: string };
    const body = requireObject(request.body);
    const existing = (await deps.settings.listJwt(principalOf(request))).find(
      (row) => row.issuer === issuer,
    );
    if (existing === undefined) {
      throw new AppError("not_found", 404, "jwt_setting_not_found");
    }
    const status = readStatus(body);
    return deps.settings.upsertJwt(principalOf(request), {
      issuer,
      expireSeconds: optionalInteger(body, "expire_seconds") ?? existing.expireSeconds,
      ...(status === undefined ? {} : { status }),
    });
  });

  app.post("/v3/admin/jwt-settings/:issuer/rotate", admin, async (request) => {
    const { issuer } = request.params as { issuer: string };
    return deps.settings.rotateJwt(principalOf(request), issuer);
  });

  app.get("/v3/admin/integrations", admin, async (request) => {
    return { items: await deps.settings.listIntegrations(principalOf(request)) };
  });

  app.put("/v3/admin/integrations/:kind", admin, async (request) => {
    const { kind } = request.params as { kind: IntegrationKind };
    return deps.settings.upsertIntegration(
      principalOf(request),
      kind,
      requireObject(request.body),
    );
  });
}

function readStatus(body: Record<string, unknown>): string | undefined {
  const value = optionalString(body, "status");
  if (value === undefined) {
    return undefined;
  }
  if (value !== "active" && value !== "disabled") {
    throw new AppError("invalid_argument", 400, "invalid_status");
  }
  return value;
}

function loginSettingInput(body: Record<string, unknown>): LoginSettingInput {
  const input: LoginSettingInput = {};
  const domainName = optionalString(body, "domain_name");
  if (domainName !== undefined) {
    input.domainName = domainName;
  }
  assignNullable(input, "path", body, "path");
  assignNullable(input, "env", body, "env");
  assignNullable(input, "title", body, "title");
  assignNullable(input, "imageUrl", body, "image_url");
  assignNullable(input, "appId", body, "app_id");
  assignNullable(input, "appIdCom", body, "app_id_com");
  assignNullable(input, "agentId", body, "agent_id");
  assignNullable(input, "loginUrl", body, "login_url");
  assignNullable(input, "githubClientId", body, "github_client_id");
  assignBoolean(input, "isEnableWechat", body, "is_enable_wechat");
  assignBoolean(input, "isEnableWechatcom", body, "is_enable_wechatcom");
  assignBoolean(input, "isEnablePhone", body, "is_enable_phone");
  assignBoolean(input, "isEnableEmail", body, "is_enable_email");
  assignBoolean(input, "isEnablePassword", body, "is_enable_password");
  assignBoolean(input, "allowRegister", body, "allow_register");
  const issuer = optionalString(body, "issuer");
  if (issuer !== undefined) {
    input.issuer = issuer;
  }
  assignSecret(input, "wechatWebSecret", body, "wechat_web_secret");
  assignSecret(input, "wechatComSecret", body, "wechat_com_secret");
  assignSecret(input, "githubClientSecret", body, "github_client_secret");
  assignSecret(input, "wechatToken", body, "wechat_token");
  assignSecret(input, "wechatAesKey", body, "wechat_aes_key");
  return input;
}

function assignNullable<K extends keyof LoginSettingInput>(
  input: LoginSettingInput,
  field: K,
  body: Record<string, unknown>,
  snake: string,
): void {
  const value = optionalNullableString(body, snake);
  if (value !== undefined) {
    input[field] = value as LoginSettingInput[K];
  }
}

function assignBoolean<K extends keyof LoginSettingInput>(
  input: LoginSettingInput,
  field: K,
  body: Record<string, unknown>,
  snake: string,
): void {
  const value = optionalBoolean(body, snake);
  if (value !== undefined) {
    input[field] = value as LoginSettingInput[K];
  }
}

function assignSecret<K extends keyof LoginSettingInput>(
  input: LoginSettingInput,
  field: K,
  body: Record<string, unknown>,
  snake: string,
): void {
  const value = optionalString(body, snake);
  if (value !== undefined) {
    input[field] = value as LoginSettingInput[K];
  }
}
