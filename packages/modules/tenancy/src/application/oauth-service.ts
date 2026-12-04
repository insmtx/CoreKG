import { AppError } from "@corekg/framework";
import { LOGIN_WAY } from "../domain/auth.js";
import type { LoginWay } from "../domain/auth.js";
import type { LoginSetting } from "../domain/login-setting.js";
import type { AuthService } from "./auth-service.js";
import type { LoginResult, RegisterOAuthInput } from "./dto.js";
import type { OAuthProfile, OAuthProvider, OAuthProviderConfig } from "./external-ports.js";
import type { AuthRepository } from "./ports/auth-repository.js";
import type { TokenService } from "./ports/credentials.js";
import type { IdentityRepository } from "./ports/identity-repository.js";
import type { LoginSettingRepository } from "./ports/login-setting-repository.js";

const STATE_TTL_SECONDS = 600;
const PENDING_TTL_SECONDS = 600;
const DEFAULT_DOMAIN = "localhost";

const PROVIDER_WAYS: Record<string, LoginWay> = {
  wechat_web: LOGIN_WAY.wechatWeb,
  wechat_mp: LOGIN_WAY.wechatMp,
  work_wechat: LOGIN_WAY.workWechat,
  github: LOGIN_WAY.github,
};

export interface OAuthDeps {
  identity: IdentityRepository;
  authRepository: AuthRepository;
  loginSettings: LoginSettingRepository;
  tokens: TokenService;
  providers: Partial<Record<string, OAuthProvider>>;
  accounts: AuthService;
}

export class OAuthService {
  constructor(private readonly deps: OAuthDeps) {}

  async authorizeUrl(
    provider: string,
    input: { domainName: string; redirectUri: string },
  ): Promise<{ url: string; state: string }> {
    const setting = await this.requireSetting(input.domainName);
    this.assertEnabled(provider, setting);
    const implementation = this.requireProvider(provider);
    const state = this.deps.tokens.generateRefreshToken();
    await this.deps.authRepository.createOAuthState({
      stateHash: this.deps.tokens.hashToken(state),
      provider,
      domainName: setting.domainName,
      redirectUri: input.redirectUri,
      expiresAt: new Date(Date.now() + STATE_TTL_SECONDS * 1000),
    });
    const url = implementation.buildAuthorizeUrl({
      state,
      redirectUri: input.redirectUri,
      config: providerConfig(provider, setting),
    });
    return { url, state };
  }

  async login(
    provider: string,
    input: { code: string; state: string; domainName?: string },
  ): Promise<LoginResult> {
    const state = await this.deps.authRepository.consumeOAuthState(
      this.deps.tokens.hashToken(input.state),
    );
    if (state === undefined || state.provider !== provider) {
      throw new AppError("invalid_argument", 400, "invalid_state");
    }
    const setting = await this.requireSetting(input.domainName ?? state.domainName ?? undefined);
    this.assertEnabled(provider, setting);
    const implementation = this.requireProvider(provider);
    const profile = await implementation.exchangeCode({
      code: input.code,
      redirectUri: state.redirectUri,
      config: providerConfig(provider, setting),
    });

    const bound = await this.deps.identity.findExternalIdentity(provider, profile.externalId);
    if (bound !== undefined) {
      const user = await this.deps.identity.findUserById(bound.userId);
      if (user === undefined) {
        throw new AppError("unauthenticated", 401, "unauthenticated");
      }
      return this.deps.accounts.loginUser(
        user,
        setting.issuer,
        setting.allowRegister,
        PROVIDER_WAYS[provider] ?? LOGIN_WAY.unknown,
      );
    }

    if (!setting.allowRegister) {
      throw new AppError("not_found", 404, "not_registered");
    }
    const registerToken = this.deps.tokens.generateRefreshToken();
    await this.deps.authRepository.createPendingRegistration({
      tokenHash: this.deps.tokens.hashToken(registerToken),
      provider,
      profile,
      issuer: setting.issuer,
      expiresAt: new Date(Date.now() + PENDING_TTL_SECONDS * 1000),
    });
    return { status: "register", registerToken };
  }

  async register(input: RegisterOAuthInput): Promise<LoginResult> {
    const pending = await this.deps.authRepository.consumePendingRegistration(
      this.deps.tokens.hashToken(input.registerToken),
    );
    if (pending === undefined) {
      throw new AppError("invalid_argument", 400, "invalid_register_token");
    }
    const profile = pending.profile as Partial<OAuthProfile>;
    if (typeof profile.externalId !== "string") {
      throw new AppError("invalid_argument", 400, "invalid_register_token");
    }
    // Only the provider-vouched email may become the account email; `identify`
    // is self-asserted and must not be able to pre-claim someone else's address.
    const email =
      typeof profile.email === "string" && profile.email.trim() !== ""
        ? profile.email.trim().toLowerCase()
        : undefined;
    if (email !== undefined && (await this.deps.identity.findUserByEmail(email)) !== undefined) {
      throw new AppError("conflict", 409, "email_exists");
    }
    const name = input.name || profile.displayName || input.identify || email || "default";

    const account = await this.deps.accounts.provisionAccount({
      ...(email === undefined ? {} : { email: email.toLowerCase() }),
      displayName: name,
      issuer: pending.issuer,
      organizationName: name || email || "default",
    });
    await this.deps.identity.createExternalIdentity({
      provider: pending.provider,
      externalId: profile.externalId,
      ...(profile.unionId === undefined ? {} : { unionId: profile.unionId }),
      userId: account.user.id,
    });
    return this.deps.accounts.signInAccount(
      account,
      pending.issuer,
      PROVIDER_WAYS[pending.provider] ?? LOGIN_WAY.unknown,
    );
  }

  private requireProvider(provider: string): OAuthProvider {
    const implementation = this.deps.providers[provider];
    if (implementation === undefined) {
      throw new AppError("not_implemented", 501, "provider_not_configured");
    }
    return implementation;
  }

  private async requireSetting(domainName: string | undefined): Promise<LoginSetting> {
    const domain = (domainName ?? DEFAULT_DOMAIN).toLowerCase();
    const setting = await this.deps.loginSettings.findLoginSetting(domain, undefined);
    if (setting === undefined) {
      throw new AppError("not_found", 404, "login_setting_not_found");
    }
    return setting;
  }

  private assertEnabled(provider: string, setting: LoginSetting): void {
    if (
      (provider === "wechat_web" || provider === "wechat_mp") &&
      !setting.isEnableWechat
    ) {
      throw new AppError("permission_denied", 403, "provider_disabled");
    }
    if (provider === "work_wechat" && !setting.isEnableWechatcom) {
      throw new AppError("permission_denied", 403, "provider_disabled");
    }
  }
}

function providerConfig(provider: string, setting: LoginSetting): OAuthProviderConfig {
  const config = setting.config;
  if (provider === "github") {
    return {
      appId: required(setting.githubClientId, "github_client_id"),
      appSecret: requiredSecret(config.github_client_secret),
    };
  }
  if (provider === "work_wechat") {
    return {
      appId: required(setting.appIdCom, "app_id_com"),
      appSecret: requiredSecret(config.wechat_com_secret),
      ...(setting.agentId === null ? {} : { agentId: setting.agentId }),
    };
  }
  return {
    appId: required(setting.appId, "app_id"),
    appSecret: requiredSecret(config.wechat_web_secret),
  };
}

function required(value: string | null, field: string): string {
  if (value === null || value.length === 0) {
    throw new AppError("not_implemented", 501, "provider_not_configured", { field });
  }
  return value;
}

function requiredSecret(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AppError("not_implemented", 501, "provider_not_configured");
  }
  return value;
}
