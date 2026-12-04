import { randomBytes } from "node:crypto";
import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Principal } from "../domain/auth.js";
import type {
  IntegrationKind,
  IntegrationSetting,
  JwtSetting,
  LoginSetting,
} from "../domain/login-setting.js";
import { requireSysAdmin } from "./admin-policy.js";
import type {
  IntegrationSettingDto,
  JwtSettingDto,
  JwtSettingInput,
  LoginSettingDto,
  LoginSettingInput,
  PublicLoginSettings,
} from "./dto.js";
import type { LoginSettingRepository } from "./ports/login-setting-repository.js";

const DEFAULT_ISSUER = "corekg";

const SECRET_KEYS = {
  wechatWebSecret: "wechat_web_secret",
  wechatComSecret: "wechat_com_secret",
  githubClientSecret: "github_client_secret",
  wechatToken: "wechat_token",
  wechatAesKey: "wechat_aes_key",
} as const;

export interface LoginSettingDeps {
  loginSettings: LoginSettingRepository;
}

export class LoginSettingService {
  constructor(private readonly deps: LoginSettingDeps) {}

  async publicSettings(domainName: string, path?: string): Promise<PublicLoginSettings> {
    const setting = await this.deps.loginSettings.findLoginSetting(
      domainName.toLowerCase(),
      path,
    );
    if (setting === undefined) {
      throw new AppError("not_found", 404, "login_setting_not_found");
    }
    return {
      isEnableWechat: setting.isEnableWechat,
      isEnableWechatcom: setting.isEnableWechatcom,
      isEnablePhone: setting.isEnablePhone,
      isEnableEmail: setting.isEnableEmail,
      isEnablePassword: setting.isEnablePassword,
      title: setting.title,
      imageUrl: setting.imageUrl,
      appId: setting.appId,
      appIdCom: setting.appIdCom,
      agentId: setting.agentId,
      allowRegister: setting.allowRegister,
      loginUrl: setting.loginUrl,
      githubClientId: setting.githubClientId,
    };
  }

  async list(principal: Principal): Promise<LoginSettingDto[]> {
    requireSysAdmin(principal);
    return (await this.deps.loginSettings.listLoginSettings()).map(toLoginSettingDto);
  }

  async create(principal: Principal, input: LoginSettingInput): Promise<LoginSettingDto> {
    requireSysAdmin(principal);
    const domainName = input.domainName?.trim().toLowerCase();
    if (domainName === undefined || domainName.length === 0) {
      throw new AppError("invalid_argument", 400, "domain_name_required");
    }
    await this.assertPathAvailable(domainName, input.path ?? null);
    const setting = await this.deps.loginSettings.createLoginSetting({
      domainName,
      path: input.path ?? null,
      env: input.env ?? null,
      isEnableWechat: input.isEnableWechat ?? false,
      isEnableWechatcom: input.isEnableWechatcom ?? false,
      isEnablePhone: input.isEnablePhone ?? false,
      isEnableEmail: input.isEnableEmail ?? false,
      isEnablePassword: input.isEnablePassword ?? false,
      title: input.title ?? null,
      imageUrl: input.imageUrl ?? null,
      appId: input.appId ?? null,
      appIdCom: input.appIdCom ?? null,
      agentId: input.agentId ?? null,
      allowRegister: input.allowRegister ?? false,
      issuer: input.issuer ?? DEFAULT_ISSUER,
      authKey: null,
      loginUrl: input.loginUrl ?? null,
      githubClientId: input.githubClientId ?? null,
      config: mergeSecrets({}, input),
    });
    return toLoginSettingDto(setting);
  }

  async update(
    principal: Principal,
    publicId: string,
    input: LoginSettingInput,
  ): Promise<LoginSettingDto> {
    requireSysAdmin(principal);
    const setting = await this.requireLoginSetting(publicId);
    const domainName = input.domainName?.trim().toLowerCase() ?? setting.domainName;
    if (domainName.length === 0) {
      throw new AppError("invalid_argument", 400, "domain_name_required");
    }
    if (domainName !== setting.domainName || (input.path ?? setting.path) !== setting.path) {
      await this.assertPathAvailable(domainName, input.path ?? setting.path, setting.id);
    }
    const updated = await this.deps.loginSettings.updateLoginSetting(setting.id, {
      domainName,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.env === undefined ? {} : { env: input.env }),
      ...(input.isEnableWechat === undefined ? {} : { isEnableWechat: input.isEnableWechat }),
      ...(input.isEnableWechatcom === undefined
        ? {}
        : { isEnableWechatcom: input.isEnableWechatcom }),
      ...(input.isEnablePhone === undefined ? {} : { isEnablePhone: input.isEnablePhone }),
      ...(input.isEnableEmail === undefined ? {} : { isEnableEmail: input.isEnableEmail }),
      ...(input.isEnablePassword === undefined
        ? {}
        : { isEnablePassword: input.isEnablePassword }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.imageUrl === undefined ? {} : { imageUrl: input.imageUrl }),
      ...(input.appId === undefined ? {} : { appId: input.appId }),
      ...(input.appIdCom === undefined ? {} : { appIdCom: input.appIdCom }),
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      ...(input.allowRegister === undefined ? {} : { allowRegister: input.allowRegister }),
      ...(input.issuer === undefined ? {} : { issuer: input.issuer }),
      ...(input.loginUrl === undefined ? {} : { loginUrl: input.loginUrl }),
      ...(input.githubClientId === undefined
        ? {}
        : { githubClientId: input.githubClientId }),
      config: mergeSecrets(setting.config, input),
    });
    return toLoginSettingDto(updated);
  }

  async remove(principal: Principal, publicId: string): Promise<void> {
    requireSysAdmin(principal);
    const setting = await this.requireLoginSetting(publicId);
    await this.deps.loginSettings.deleteLoginSetting(setting.id);
  }

  async listJwt(principal: Principal): Promise<JwtSettingDto[]> {
    requireSysAdmin(principal);
    return (await this.deps.loginSettings.listJwtSettings()).map(toJwtSettingDto);
  }

  async upsertJwt(principal: Principal, input: JwtSettingInput): Promise<JwtSettingDto> {
    requireSysAdmin(principal);
    if (input.issuer.trim().length === 0 || input.expireSeconds <= 0) {
      throw new AppError("invalid_argument", 400, "invalid_jwt_setting");
    }
    const existing = await this.deps.loginSettings.findJwtSetting(input.issuer);
    const setting: JwtSetting = {
      id: existing?.id ?? 0,
      issuer: input.issuer,
      secret: input.secret ?? existing?.secret ?? randomBytes(32).toString("hex"),
      expireSeconds: input.expireSeconds,
      audience: "user",
      status: input.status ?? existing?.status ?? "active",
    };
    return toJwtSettingDto(await this.deps.loginSettings.upsertJwtSetting(setting));
  }

  async rotateJwt(principal: Principal, issuer: string): Promise<{ secret: string }> {
    requireSysAdmin(principal);
    const existing = await this.deps.loginSettings.findJwtSetting(issuer);
    if (existing === undefined) {
      throw new AppError("not_found", 404, "jwt_setting_not_found");
    }
    const secret = randomBytes(32).toString("hex");
    await this.deps.loginSettings.upsertJwtSetting({ ...existing, secret });
    return { secret };
  }

  async listIntegrations(principal: Principal): Promise<IntegrationSettingDto[]> {
    requireSysAdmin(principal);
    return (await this.deps.loginSettings.listIntegrationSettings()).map(toIntegrationDto);
  }

  async upsertIntegration(
    principal: Principal,
    kind: IntegrationKind,
    config: Record<string, unknown>,
  ): Promise<IntegrationSettingDto> {
    requireSysAdmin(principal);
    if (kind !== "smtp" && kind !== "aliyun_sms") {
      throw new AppError("invalid_argument", 400, "invalid_integration_kind");
    }
    const existing = await this.deps.loginSettings.findIntegrationSetting(kind);
    // Preserve stored secrets when the caller omits them; "" explicitly clears.
    const merged: Record<string, unknown> = { ...existing?.config };
    for (const [key, value] of Object.entries(config)) {
      if (value === "") {
        delete merged[key];
      } else {
        merged[key] = value;
      }
    }
    return toIntegrationDto(await this.deps.loginSettings.upsertIntegrationSetting(kind, merged));
  }

  private async requireLoginSetting(publicId: string): Promise<LoginSetting> {
    const setting = (await this.deps.loginSettings.listLoginSettings()).find(
      (row) => row.publicId === publicId,
    );
    if (setting === undefined) {
      throw new AppError("not_found", 404, "login_setting_not_found");
    }
    return setting;
  }

  private async assertPathAvailable(
    domainName: string,
    path: string | null,
    excludeId?: Id,
  ): Promise<void> {
    if (path === null || path.length === 0) {
      return;
    }
    const taken = (await this.deps.loginSettings.listLoginSettings()).some(
      (row) =>
        row.id !== excludeId &&
        row.domainName === domainName &&
        row.path === path,
    );
    if (taken) {
      throw new AppError("conflict", 409, "login_setting_path_exists");
    }
  }
}

function mergeSecrets(
  config: Record<string, unknown>,
  input: LoginSettingInput,
): Record<string, unknown> {
  const next = { ...config };
  for (const [field, key] of Object.entries(SECRET_KEYS) as Array<
    [keyof typeof SECRET_KEYS, string]
  >) {
    const value = input[field];
    if (value === undefined) {
      continue;
    }
    if (value.length === 0) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next;
}

function hasSecret(config: Record<string, unknown>, key: string): boolean {
  const value = config[key];
  return typeof value === "string" && value.length > 0;
}

function toLoginSettingDto(setting: LoginSetting): LoginSettingDto {
  return {
    id: setting.publicId,
    domainName: setting.domainName,
    path: setting.path,
    env: setting.env,
    isEnableWechat: setting.isEnableWechat,
    isEnableWechatcom: setting.isEnableWechatcom,
    isEnablePhone: setting.isEnablePhone,
    isEnableEmail: setting.isEnableEmail,
    isEnablePassword: setting.isEnablePassword,
    title: setting.title,
    imageUrl: setting.imageUrl,
    appId: setting.appId,
    appIdCom: setting.appIdCom,
    agentId: setting.agentId,
    allowRegister: setting.allowRegister,
    issuer: setting.issuer,
    loginUrl: setting.loginUrl,
    githubClientId: setting.githubClientId,
    status: setting.status,
    hasWechatWebSecret: hasSecret(setting.config, SECRET_KEYS.wechatWebSecret),
    hasWechatComSecret: hasSecret(setting.config, SECRET_KEYS.wechatComSecret),
    hasGithubClientSecret: hasSecret(setting.config, SECRET_KEYS.githubClientSecret),
    hasWechatToken: hasSecret(setting.config, SECRET_KEYS.wechatToken),
    hasWechatAesKey: hasSecret(setting.config, SECRET_KEYS.wechatAesKey),
  };
}

function toJwtSettingDto(setting: JwtSetting): JwtSettingDto {
  return {
    issuer: setting.issuer,
    expireSeconds: setting.expireSeconds,
    audience: setting.audience,
    status: setting.status,
  };
}

function toIntegrationDto(setting: IntegrationSetting): IntegrationSettingDto {
  return {
    kind: setting.kind,
    config: maskIntegration(setting.config),
    status: setting.status,
  };
}

function maskIntegration(config: Record<string, unknown>): Record<string, unknown> {
  const masked = { ...config };
  for (const key of ["password", "access_key_secret"]) {
    if (typeof masked[key] === "string" && (masked[key] as string).length > 0) {
      masked[key] = "******";
    }
  }
  return masked;
}
