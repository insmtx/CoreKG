import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { hashToken, LOGIN_WAY } from "../domain/auth.js";
import type { LoginWay, Principal } from "../domain/auth.js";
import type { User, UserIdentification } from "../domain/identity.js";
import type { LoginSetting } from "../domain/login-setting.js";
import type { Organization, SysRole } from "../domain/organization.js";
import type { EmailSender, SmsSender } from "./external-ports.js";
import type {
  ChangePasswordByRefreshInput,
  ChangePasswordInput,
  ChooseUinInput,
  CodeChannel,
  CodeLoginInput,
  LoginResult,
  OrgDto,
  PasswordLoginInput,
  RegisterInput,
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
import type { TransactionManager } from "./ports/transaction.js";

const DEFAULT_DOMAIN = "localhost";
const REFRESH_TTL_SECONDS = 300;
const CODE_TTL_SECONDS = 300;
const CODE_COOLDOWN_SECONDS = 60;
const MAX_CODE_ATTEMPTS = 5;
const PASSWORD_ATTEMPT_WINDOW_SECONDS = 300;
const MAX_PASSWORD_ATTEMPTS = 5;
const OPO_TTL_SECONDS = 365 * 24 * 60 * 60;

export interface AuthDeps {
  identity: IdentityRepository;
  organizations: OrganizationRepository;
  auth: AuthRepository;
  loginSettings: LoginSettingRepository;
  sms: SmsSender;
  email: EmailSender;
  passwords: PasswordHasher;
  tokens: TokenService;
  transactions: TransactionManager;
}

interface Membership {
  uin: UserIdentification;
  org: Organization;
  sysRole: SysRole;
}

type BooleanLoginField = "isEnablePassword" | "isEnableEmail" | "isEnablePhone";

export class AuthService {
  private dummyHash: Promise<string> | undefined;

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
      // Same scrypt cost as a real check, so timing does not reveal existence.
      await this.deps.passwords.verify(input.password, await this.timingHash());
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

  /** Changes the initial password before the client holds a JWT (V2 login flow). */
  async changePasswordByRefreshToken(input: ChangePasswordByRefreshInput): Promise<void> {
    requirePasswordPolicy(input.newPassword);
    const user = await this.deps.identity.findUserByPublicId(input.userId);
    if (user === undefined || user.passwordHash === null) {
      throw invalidCredentials();
    }
    const valid = await this.deps.auth.hasRefreshToken(
      user.id,
      this.deps.tokens.hashToken(input.refreshToken),
    );
    if (!valid) {
      throw invalidRefresh();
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
      uin: toUinDto(uin, org, principal.sysRole ?? "sys_employee"),
      roles: principal.sysRole === undefined ? [] : [principal.sysRole],
    };
  }

  async updateProfile(
    principal: Principal,
    input: { displayName?: string; avatarUrl?: string; bio?: string },
  ): Promise<User> {
    return this.deps.identity.updateUserProfile(principal.userId, {
      ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
      ...(input.avatarUrl === undefined ? {} : { avatarUrl: input.avatarUrl }),
      ...(input.bio === undefined ? {} : { bio: input.bio }),
    });
  }

  async logout(): Promise<void> {
    // V2-compatible: JWTs stay valid until expiry, so logout has no server side effect.
  }

  /** Resolves a JWT or a `yg-` API key into the caller's principal. */
  async authenticate(token: string): Promise<Principal> {
    if (token.split(".").length === 3) {
      try {
        const claims = await this.deps.tokens.verify(token, async (issuer) => {
          const setting = await this.deps.loginSettings.findJwtSetting(issuer);
          return setting?.secret;
        });
        const principal = await this.deps.auth.findPrincipalByUinId(claims.c);
        if (principal !== undefined) {
          return principal;
        }
      } catch {
        throw new AppError("unauthenticated", 401, "unauthenticated");
      }
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
    const principal = await this.deps.auth.findPrincipalByKeyHash(hashToken(token));
    if (principal === undefined) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
    return principal;
  }

  async register(input: RegisterInput): Promise<LoginResult> {
    const setting = await this.requireSetting(input.domainName, "isEnablePassword");
    if (!setting.allowRegister) {
      throw new AppError("permission_denied", 403, "register_disabled");
    }
    requirePasswordPolicy(input.password);
    const email = normalizeIdentifier("email", input.email);
    if (email.length === 0) {
      throw new AppError("invalid_argument", 400, "email_required");
    }
    if ((await this.deps.identity.findUserByEmail(email)) !== undefined) {
      throw new AppError("conflict", 409, "email_exists");
    }

    const account = await this.provisionAccount({
      email,
      passwordHash: await this.deps.passwords.hash(input.password),
      issuer: setting.issuer,
      organizationName: input.name?.trim() || email,
      ...(input.name === undefined ? {} : { displayName: input.name }),
    });
    const tokens = await this.signFor(
      account.user,
      account.membership.uin,
      setting.issuer,
      LOGIN_WAY.password,
    );
    return successResult(account, tokens);
  }

  async chooseUin(input: ChooseUinInput): Promise<LoginResult> {
    const user = await this.deps.identity.findUserByPublicId(input.userId);
    if (user === undefined) {
      throw invalidRefresh();
    }
    const uin = await this.deps.identity.findUinByPublicId(input.uinPublicId);
    const membership = uin === undefined ? undefined : await this.membershipFor(uin, user.id);
    if (membership === undefined) {
      throw invalidRefresh();
    }
    const consumed = await this.deps.auth.consumeRefreshToken(
      user.id,
      this.deps.tokens.hashToken(input.refreshToken),
    );
    if (!consumed) {
      throw invalidRefresh();
    }
    const tokens = await this.signFor(
      user,
      membership.uin,
      membership.uin.issuer,
      input.loginWay ?? LOGIN_WAY.unknown,
    );
    return successResult({ user, membership }, tokens);
  }

  async switchUin(
    principal: Principal,
    uinPublicId: string,
    loginWay: LoginWay = LOGIN_WAY.unknown,
  ): Promise<{ token: string }> {
    const uin = await this.deps.identity.findUinByPublicId(uinPublicId);
    const membership = uin === undefined ? undefined : await this.membershipFor(uin, principal.userId);
    if (uin === undefined || membership === undefined) {
      throw new AppError("not_found", 404, "uin_not_found");
    }
    return { token: await this.mintToken(uin, uin.issuer, loginWay) };
  }

  async listUins(principal: Principal): Promise<UinDto[]> {
    const memberships = await this.resolveMemberships(principal.userId);
    return memberships.map(({ uin, org, sysRole }) => toUinDto(uin, org, sysRole));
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
    if (user !== undefined) {
      return this.completeLogin(user, setting, way);
    }
    if (!setting.allowRegister) {
      throw new AppError("not_found", 404, "not_registered");
    }
    const account = await this.provisionAccount({
      ...(channel === "email" ? { email: identifier } : { phone: identifier }),
      issuer: setting.issuer,
      organizationName: identifier,
    });
    const tokens = await this.signFor(
      account.user,
      account.membership.uin,
      setting.issuer,
      way,
      OPO_TTL_SECONDS,
    );
    return successResult(account, tokens);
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
    return this.loginUser(user, setting.issuer, setting.allowRegister, way);
  }

  /** Shared terminal step for every login method (password, code, OAuth). */
  async loginUser(
    user: User,
    issuer: string,
    allowRegister: boolean,
    way: LoginWay,
  ): Promise<LoginResult> {
    const memberships = await this.resolveMemberships(user.id, issuer);
    if (memberships.length === 0) {
      if (!allowRegister) {
        throw new AppError("not_found", 404, "not_registered");
      }
      return { status: "not_registered" };
    }
    if (memberships.length > 1) {
      return {
        status: "choose_uin",
        userId: user.publicId,
        refreshToken: await this.issueRefreshToken(user.id),
        uins: memberships.map(({ uin, org, sysRole }) => toUinDto(uin, org, sysRole)),
      };
    }

    const membership = memberships[0] as Membership;
    return this.signInAccount({ user, membership }, issuer, way);
  }

  /** Signs a freshly provisioned account in; used by registration and OAuth. */
  async signInAccount(
    account: { user: User; membership: Membership },
    issuer: string,
    way: LoginWay,
    ttlSeconds?: number,
  ): Promise<LoginResult> {
    const tokens = await this.signFor(
      account.user,
      account.membership.uin,
      issuer,
      way,
      ttlSeconds,
    );
    return successResult(account, tokens);
  }

  private async resolveMemberships(userId: Id, issuer?: string): Promise<Membership[]> {
    const uins = await this.deps.identity.listUins(userId, issuer);
    const memberships: Membership[] = [];
    for (const uin of uins) {
      const membership = await this.membershipFor(uin, userId);
      if (membership !== undefined) {
        memberships.push(membership);
      }
    }
    return memberships;
  }

  /** A UIN is a login identity only when it is a company UIN with an active employee. */
  private async membershipFor(
    uin: UserIdentification,
    userId: Id,
  ): Promise<Membership | undefined> {
    if (uin.subjectType !== "company" || uin.orgId === null || uin.status !== "normal") {
      return undefined;
    }
    const employee = await this.deps.organizations.findEmployee(uin.orgId, userId);
    if (employee === undefined || employee.status !== "active") {
      return undefined;
    }
    const org = await this.deps.organizations.getOrganization(uin.orgId);
    if (org === undefined || org.status !== "active") {
      return undefined;
    }
    return { uin, org, sysRole: employee.sysRole };
  }

  async provisionAccount(input: {
    email?: string;
    phone?: string;
    displayName?: string;
    passwordHash?: string;
    issuer: string;
    organizationName: string;
  }): Promise<{ user: User; membership: Membership }> {
    return this.deps.transactions.transaction(async (tx) => {
      const user = await tx.identity.createUser({
        ...(input.email === undefined ? {} : { email: input.email }),
        ...(input.phone === undefined ? {} : { phone: input.phone }),
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
        ...(input.passwordHash === undefined ? {} : { passwordHash: input.passwordHash }),
      });
      const org = await tx.organizations.createOrganization(input.organizationName);
      await tx.workspaces.createWorkspace(org.id, "default");
      const name = input.displayName ?? input.email ?? input.phone ?? org.name;
      const company = await tx.identity.createUin({
        userId: user.id,
        orgId: org.id,
        subjectType: "company",
        issuer: input.issuer,
        name,
      });
      await tx.identity.createUin({
        userId: user.id,
        orgId: null,
        subjectType: "individual",
        issuer: input.issuer,
        name,
      });
      await tx.organizations.createEmployee({
        orgId: org.id,
        userId: user.id,
        uinId: company.id,
        sysRole: "sys_admin",
      });
      return { user, membership: { uin: company, org, sysRole: "sys_admin" } };
    });
  }

  private timingHash(): Promise<string> {
    this.dummyHash ??= this.deps.passwords.hash("timing-only-never-a-user");
    return this.dummyHash;
  }

  private async signFor(
    user: User,
    uin: UserIdentification,
    issuer: string,
    way: LoginWay,
    ttlSeconds?: number,
  ): Promise<{ token: string; refreshToken: string }> {
    const token = await this.mintToken(uin, issuer, way, ttlSeconds);
    await this.deps.identity.updateUserLastLogin(user.id);
    return { token, refreshToken: await this.issueRefreshToken(user.id) };
  }

  private async mintToken(
    uin: UserIdentification,
    issuer: string,
    way: LoginWay,
    ttlSeconds?: number,
  ): Promise<string> {
    const jwt = await this.deps.loginSettings.findJwtSetting(issuer);
    if (jwt === undefined) {
      throw new AppError("not_found", 404, "jwt_setting_not_found");
    }
    const now = Math.floor(Date.now() / 1000);
    const exp = now + (ttlSeconds ?? jwt.expireSeconds);
    return this.deps.tokens.sign(
      {
        c: uin.id,
        t: now,
        e: exp,
        i: issuer,
        a: "user",
        l: way,
        iat: now,
        exp,
      },
      jwt.secret,
    );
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

function invalidRefresh(): AppError {
  return new AppError("unauthenticated", 401, "invalid_refresh_token");
}

function successResult(
  account: { user: User; membership: Membership },
  tokens: { token: string; refreshToken: string },
): LoginResult {
  return {
    status: "success",
    ...tokens,
    user: toUserDto(account.user),
    uin: toUinDto(account.membership.uin, account.membership.org, account.membership.sysRole),
    org: toOrgDto(account.membership.org),
  };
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

function toUinDto(
  uin: UserIdentification,
  org: Organization | undefined,
  role: SysRole,
): UinDto {
  return {
    id: uin.publicId,
    orgId: org?.publicId ?? null,
    name: uin.name,
    subjectType: uin.subjectType,
    issuer: uin.issuer,
    role,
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
