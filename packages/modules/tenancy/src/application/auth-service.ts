import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { LOGIN_WAY } from "../domain/auth.js";
import type { LoginWay, Principal } from "../domain/auth.js";
import type { User, UserIdentification } from "../domain/identity.js";
import type { LoginSetting } from "../domain/login-setting.js";
import type { Organization } from "../domain/organization.js";
import type { EmailSender, SmsSender } from "./external-ports.js";
import type {
  ChangePasswordInput,
  CodeChannel,
  CodeLoginInput,
  LoginResult,
  OrgDto,
  PasswordLoginInput,
  ResetPasswordInput,
  SendResetCodeInput,
  UinDto,
  UserDto,
  Whoami,
} from "./dto.js";
import type { AuthRepository } from "./ports/auth-repository.js";
import type { IdentityRepository } from "./ports/identity-repository.js";
import type { LoginSettingRepository } from "./ports/login-setting-repository.js";
import type { OrganizationRepository } from "./ports/organization-repository.js";
import type { PasswordHasher, TokenService } from "./ports/credentials.js";

const DEFAULT_DOMAIN = "localhost";
const REFRESH_TTL_SECONDS = 300;
const CODE_TTL_SECONDS = 300;
const CODE_COOLDOWN_SECONDS = 60;
const MAX_CODE_ATTEMPTS = 5;
const PASSWORD_ATTEMPT_WINDOW_SECONDS = 300;
const MAX_PASSWORD_ATTEMPTS = 5;

export interface AuthDeps {
  identity: IdentityRepository;
  organizations: OrganizationRepository;
  auth: AuthRepository;
  loginSettings: LoginSettingRepository;
  sms: SmsSender;
  email: EmailSender;
  passwords: PasswordHasher;
  tokens: TokenService;
}

interface Membership {
  uin: UserIdentification;
  org: Organization;
}

type BooleanLoginField = "isEnablePassword" | "isEnableEmail" | "isEnablePhone";

export class AuthService {
  constructor(private readonly deps: AuthDeps) {}

  async loginWithPassword(input: PasswordLoginInput): Promise<LoginResult> {
    const setting = await this.requireSetting(input.domainName, "isEnablePassword");
    const username = input.username.trim();
    if (username.length === 0) {
      throw new AppError("invalid_argument", 400, "username_required");
    }

    const attemptKey = `login:password:${setting.domainName}:${username.toLowerCase()}`;
    const failures = await this.deps.auth.incrementAttempt(
      attemptKey,
      PASSWORD_ATTEMPT_WINDOW_SECONDS,
    );
    if (failures > MAX_PASSWORD_ATTEMPTS) {
      throw new AppError("rate_limited", 429, "rate_limited");
    }

    const user = username.includes("@")
      ? await this.deps.identity.findUserByEmail(username)
      : await this.deps.identity.findUserByPhone(username);
    if (user === undefined || user.passwordHash === null) {
      throw invalidCredentials();
    }
    if (!(await this.deps.passwords.verify(input.password, user.passwordHash))) {
      throw invalidCredentials();
    }
    await this.deps.auth.resetAttempt(attemptKey);
    return this.completeLogin(user, setting, LOGIN_WAY.password);
  }

  async loginWithEmailCode(input: CodeLoginInput): Promise<LoginResult> {
    return this.loginWithCode(input.email, "email", LOGIN_WAY.email, input);
  }

  async loginWithPhoneCode(input: CodeLoginInput): Promise<LoginResult> {
    return this.loginWithCode(input.phone, "phone", LOGIN_WAY.phone, input);
  }

  async sendResetCode(input: SendResetCodeInput): Promise<void> {
    await this.requireSetting(input.domainName, channelField(input.channel));
    const identifier = normalizeIdentifier(input.channel, input.identifier);
    const cooldownKey = `otp:send:${input.channel}:${identifier}`;
    const sends = await this.deps.auth.incrementAttempt(cooldownKey, CODE_COOLDOWN_SECONDS);
    if (sends > 1) {
      throw new AppError("rate_limited", 429, "rate_limited");
    }

    const user =
      input.channel === "email"
        ? await this.deps.identity.findUserByEmail(identifier)
        : await this.deps.identity.findUserByPhone(identifier);
    // Unknown identifiers get the same success-shaped response: no account enumeration.
    if (user === undefined) {
      return;
    }

    const code = this.deps.tokens.generateCode();
    await this.deps.auth.insertVerificationCode({
      scene: "reset",
      channel: input.channel,
      identifier,
      codeHash: this.deps.tokens.hashCode(code),
      expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000),
    });

    if (input.channel === "email") {
      const config = await this.requireIntegration("smtp");
      await this.deps.email.sendVerifyCode({
        email: identifier,
        code,
        config: toSmtpConfig(config),
      });
    } else {
      const config = await this.requireIntegration("aliyun_sms");
      await this.deps.sms.sendVerifyCode({
        phone: identifier,
        code,
        config: toAliyunSmsConfig(config),
      });
    }
  }

  async resetPassword(input: ResetPasswordInput): Promise<void> {
    await this.requireSetting(input.domainName, channelField(input.channel));
    requirePasswordPolicy(input.newPassword);
    const identifier = normalizeIdentifier(input.channel, input.identifier);
    await this.consumeCode("reset", input.channel, identifier, input.code);

    const user =
      input.channel === "email"
        ? await this.deps.identity.findUserByEmail(identifier)
        : await this.deps.identity.findUserByPhone(identifier);
    if (user === undefined) {
      throw invalidCredentials();
    }
    await this.deps.identity.updateUserPassword(user.id, await this.deps.passwords.hash(input.newPassword));
  }

  async changePassword(principal: Principal, input: ChangePasswordInput): Promise<void> {
    requirePasswordPolicy(input.newPassword);
    const user = await this.deps.identity.findUserById(principal.userId);
    if (user === undefined || user.passwordHash === null) {
      throw invalidCredentials();
    }
    if (!(await this.deps.passwords.verify(input.oldPassword, user.passwordHash))) {
      throw invalidCredentials();
    }
    await this.deps.identity.updateUserPassword(user.id, await this.deps.passwords.hash(input.newPassword));
  }

  async me(principal: Principal): Promise<Whoami> {
    const [user, uin, org] = await Promise.all([
      this.deps.identity.findUserById(principal.userId),
      this.deps.identity.findUinById(principal.uinId),
      this.deps.organizations.getOrganization(principal.orgId),
    ]);
    if (user === undefined || uin === undefined || org === undefined) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
    // Roles arrive with the permission module; v1 keeps the V2 employee role.
    return {
      user: toUserDto(user),
      org: toOrgDto(org),
      uin: toUinDto(uin, org),
      roles: principal.sysRole === undefined ? [] : [principal.sysRole],
    };
  }

  async logout(): Promise<void> {
    // V2-compatible: JWTs stay valid until expiry, so logout has no server side effect.
  }

  private async loginWithCode(
    rawIdentifier: string | undefined,
    channel: CodeChannel,
    way: LoginWay,
    input: CodeLoginInput,
  ): Promise<LoginResult> {
    const setting = await this.requireSetting(input.domainName, channelField(channel));
    if (rawIdentifier === undefined || rawIdentifier.trim().length === 0) {
      throw new AppError("invalid_argument", 400, "identifier_required");
    }
    const identifier = normalizeIdentifier(channel, rawIdentifier);
    await this.consumeCode("login", channel, identifier, input.code);

    const user =
      channel === "email"
        ? await this.deps.identity.findUserByEmail(identifier)
        : await this.deps.identity.findUserByPhone(identifier);
    if (user === undefined) {
      return this.missingAccount(setting);
    }
    return this.completeLogin(user, setting, way);
  }

  private async consumeCode(
    scene: "login" | "reset",
    channel: CodeChannel,
    identifier: string,
    code: string,
  ): Promise<void> {
    const attemptKey = `otp:verify:${channel}:${identifier}`;
    const failures = await this.deps.auth.incrementAttempt(attemptKey, CODE_TTL_SECONDS);
    if (failures > MAX_CODE_ATTEMPTS) {
      throw new AppError("rate_limited", 429, "rate_limited");
    }
    const accepted = await this.deps.auth.consumeVerificationCode({
      scene,
      channel,
      identifier,
      codeHash: this.deps.tokens.hashCode(code),
    });
    if (!accepted) {
      throw new AppError("unauthenticated", 401, "invalid_code");
    }
    await this.deps.auth.resetAttempt(attemptKey);
  }

  private async completeLogin(
    user: User,
    setting: LoginSetting,
    way: LoginWay,
  ): Promise<LoginResult> {
    const memberships = await this.resolveMemberships(user.id, setting.issuer);
    if (memberships.length === 0) {
      return this.missingAccount(setting);
    }
    if (memberships.length > 1) {
      return {
        status: "choose_uin",
        userId: user.publicId,
        refreshToken: await this.issueRefreshToken(user.id),
        uins: memberships.map(({ uin, org }) => toUinDto(uin, org)),
      };
    }

    const membership = memberships[0] as Membership;
    const tokens = await this.signFor(user, membership.uin, setting, way);
    return {
      status: "success",
      ...tokens,
      user: toUserDto(user),
      uin: toUinDto(membership.uin, membership.org),
      org: toOrgDto(membership.org),
    };
  }

  private missingAccount(setting: LoginSetting): LoginResult {
    if (setting.allowRegister) {
      return { status: "not_registered" };
    }
    throw new AppError("not_found", 404, "not_registered");
  }

  private async resolveMemberships(userId: Id, issuer: string): Promise<Membership[]> {
    const uins = await this.deps.identity.listUins(userId, issuer);
    const memberships: Membership[] = [];
    for (const uin of uins) {
      if (uin.subjectType !== "company" || uin.orgId === null) {
        continue;
      }
      const employee = await this.deps.organizations.findEmployee(uin.orgId, userId);
      if (employee === undefined || employee.status !== "active") {
        continue;
      }
      const org = await this.deps.organizations.getOrganization(uin.orgId);
      if (org === undefined || org.status !== "active") {
        continue;
      }
      memberships.push({ uin, org });
    }
    return memberships;
  }

  private async signFor(
    user: User,
    uin: UserIdentification,
    setting: LoginSetting,
    way: LoginWay,
    ttlSeconds?: number,
  ): Promise<{ token: string; refreshToken: string }> {
    const jwt = await this.deps.loginSettings.findJwtSetting(setting.issuer);
    if (jwt === undefined) {
      throw new AppError("not_found", 404, "jwt_setting_not_found");
    }
    const now = Math.floor(Date.now() / 1000);
    const exp = now + (ttlSeconds ?? jwt.expireSeconds);
    const token = this.deps.tokens.sign(
      {
        c: uin.id,
        t: now,
        e: exp,
        i: setting.issuer,
        a: "user",
        l: way,
        iat: now,
        exp,
      },
      jwt.secret,
    );
    await this.deps.identity.updateUserLastLogin(user.id);
    return { token, refreshToken: await this.issueRefreshToken(user.id) };
  }

  private async issueRefreshToken(userId: Id): Promise<string> {
    const refreshToken = this.deps.tokens.generateRefreshToken();
    await this.deps.auth.upsertRefreshToken(
      userId,
      this.deps.tokens.hashToken(refreshToken),
      new Date(Date.now() + REFRESH_TTL_SECONDS * 1000),
    );
    return refreshToken;
  }

  private async requireSetting(
    domainName: string | undefined,
    field: BooleanLoginField,
  ): Promise<LoginSetting> {
    const domain = (domainName ?? DEFAULT_DOMAIN).toLowerCase();
    const setting = await this.deps.loginSettings.findLoginSetting(domain, undefined);
    if (setting === undefined) {
      throw new AppError("not_found", 404, "login_setting_not_found");
    }
    if (!setting[field]) {
      throw new AppError("permission_denied", 403, "provider_disabled");
    }
    return setting;
  }

  private async requireIntegration(kind: "smtp" | "aliyun_sms"): Promise<Record<string, unknown>> {
    const setting = await this.deps.loginSettings.findIntegrationSetting(kind);
    if (setting === undefined || setting.status !== "active") {
      throw new AppError("not_implemented", 501, "provider_not_configured");
    }
    return setting.config;
  }
}

function invalidCredentials(): AppError {
  return new AppError("unauthenticated", 401, "invalid_credentials");
}

function channelField(channel: CodeChannel): BooleanLoginField {
  return channel === "email" ? "isEnableEmail" : "isEnablePhone";
}

function normalizeIdentifier(channel: CodeChannel, identifier: string): string {
  return channel === "email" ? identifier.trim().toLowerCase() : identifier.trim();
}

function requirePasswordPolicy(password: string): void {
  if (password.length < 8 || password.length > 128) {
    throw new AppError("invalid_argument", 400, "invalid_password");
  }
}

function toUserDto(user: User): UserDto {
  return {
    id: user.publicId,
    email: user.email,
    phone: user.phone,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    passwordChanged: user.passwordChanged,
  };
}

function toOrgDto(org: Organization): OrgDto {
  return { id: org.publicId, name: org.name };
}

function toUinDto(uin: UserIdentification, org: Organization | undefined): UinDto {
  return {
    id: uin.publicId,
    orgId: org?.publicId ?? null,
    name: uin.name,
    subjectType: uin.subjectType,
    lastLoginAt: uin.lastLoginAt,
  };
}

function pick(config: Record<string, unknown>, camel: string, snake: string): string {
  const value = config[camel] ?? config[snake];
  if (typeof value !== "string") {
    throw new AppError("not_implemented", 501, "provider_not_configured");
  }
  return value;
}

function toSmtpConfig(config: Record<string, unknown>) {
  return {
    addr: pick(config, "addr", "addr"),
    username: pick(config, "username", "username"),
    password: pick(config, "password", "password"),
    nickname: pick(config, "nickname", "nickname"),
    from: pick(config, "from", "from"),
  };
}

function toAliyunSmsConfig(config: Record<string, unknown>) {
  return {
    accessKeyId: pick(config, "accessKeyId", "access_key_id"),
    accessKeySecret: pick(config, "accessKeySecret", "access_key_secret"),
    regionId: pick(config, "regionId", "region_id"),
    signName: pick(config, "signName", "sign_name"),
    templateCode: pick(config, "templateCode", "template_code"),
  };
}
