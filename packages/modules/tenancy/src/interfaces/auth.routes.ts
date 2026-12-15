import { AppError, type AppServer } from "@corekg/framework";
import type { LoginResult } from "../application/dto.js";
import type { AuthService } from "../application/auth-service.js";
import type { CliAuthService } from "../application/cli-auth-service.js";
import type { OAuthService } from "../application/oauth-service.js";
import type { OboService } from "../application/obo-service.js";
import type { LoginWay, Principal } from "../domain/auth.js";
import type { createAuthenticator } from "./authentication.js";
import {
  optionalInteger,
  optionalString,
  queryString,
  requireObject,
  requireString,
} from "./http-input.js";
import { verifyServiceIdentity } from "./service-identity.js";

export interface AuthRouteDeps {
  accounts: AuthService;
  oauth: OAuthService;
  cli: CliAuthService;
  obo: OboService;
  authenticator: ReturnType<typeof createAuthenticator>;
  serviceIdentitySecret?: string;
}

export function registerAuthRoutes(app: AppServer, deps: AuthRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/auth/login/password", async (request) => {
    const body = requireObject(request.body);
    return loginResponse(
      await deps.accounts.loginWithPassword({
        username: requireString(body, "username"),
        password: requireString(body, "password"),
        ...domainName(body),
      }),
    );
  });

  app.post("/v3/auth/login/email-code", async (request) => {
    const body = requireObject(request.body);
    return loginResponse(
      await deps.accounts.loginWithEmailCode({
        email: requireString(body, "email"),
        code: requireString(body, "code"),
        ...domainName(body),
      }),
    );
  });

  app.post("/v3/auth/login/phone-code", async (request) => {
    const body = requireObject(request.body);
    return loginResponse(
      await deps.accounts.loginWithPhoneCode({
        phone: requireString(body, "phone"),
        code: requireString(body, "code"),
        ...domainName(body),
      }),
    );
  });

  app.post("/v3/auth/register", async (request) => {
    const body = requireObject(request.body);
    return loginResponse(
      await deps.accounts.register({
        email: requireString(body, "email"),
        password: requireString(body, "password"),
        ...(optionalString(body, "name") === undefined
          ? {}
          : { name: optionalString(body, "name") as string }),
        ...domainName(body),
      }),
    );
  });

  app.post("/v3/auth/register/oauth", async (request) => {
    const body = requireObject(request.body);
    return loginResponse(
      await deps.oauth.register({
        registerToken: requireString(body, "register_token"),
        identify: requireString(body, "identify"),
        name: requireString(body, "name"),
        ...domainName(body),
      }),
    );
  });

  app.get("/v3/auth/oauth/:provider/url", async (request) => {
    const { provider } = request.params as { provider: string };
    const query = requireObject(request.query);
    const redirectUri = queryString(query, "redirect_uri");
    if (redirectUri === undefined) {
      throw new AppError("invalid_argument", 400, "redirect_uri_required");
    }
    return deps.oauth.authorizeUrl(provider, {
      domainName: queryString(query, "domain_name") ?? "localhost",
      redirectUri,
    });
  });

  app.post("/v3/auth/login/oauth/:provider", async (request) => {
    const { provider } = request.params as { provider: string };
    const body = requireObject(request.body);
    return loginResponse(
      await deps.oauth.login(provider, {
        code: requireString(body, "code"),
        state: requireString(body, "state"),
        ...domainName(body),
      }),
    );
  });

  app.post("/v3/auth/choose-uin", async (request) => {
    const body = requireObject(request.body);
    return loginResponse(
      await deps.accounts.chooseUin({
        userId: requireString(body, "user_id"),
        refreshToken: requireString(body, "refresh_token"),
        uinPublicId: requireString(body, "uin_id"),
        ...(readLoginWay(body) === undefined ? {} : { loginWay: readLoginWay(body) as LoginWay }),
      }),
    );
  });

  app.post("/v3/auth/password/reset/request", async (request) => {
    const body = requireObject(request.body);
    await deps.accounts.sendResetCode({
      channel: readChannel(body),
      identifier: requireString(body, "identifier"),
      ...domainName(body),
    });
    return { status: "sent" };
  });

  app.post("/v3/auth/password/reset/confirm", async (request) => {
    const body = requireObject(request.body);
    await deps.accounts.resetPassword({
      channel: readChannel(body),
      identifier: requireString(body, "identifier"),
      code: requireString(body, "code"),
      newPassword: requireString(body, "new_password"),
      ...domainName(body),
    });
    return { status: "ok" };
  });

  app.post("/v3/auth/cli/start", async () => {
    const result = await deps.cli.start();
    return {
      device_code: result.deviceCode,
      user_code: result.userCode,
      expires_in: result.expiresIn,
      interval: result.interval,
    };
  });

  app.post("/v3/auth/cli/poll", async (request) => {
    const body = requireObject(request.body);
    const result = await deps.cli.poll(requireString(body, "device_code"));
    return {
      status: result.status,
      ...(result.apiKey === undefined ? {} : { api_key: result.apiKey }),
    };
  });

  app.get("/v3/auth/me", { preHandler: authenticate }, async (request) => {
    const me = await deps.accounts.me(principalOf(request));
    return {
      user: me.user,
      org: me.org,
      uin: me.uin,
      roles: me.roles,
    };
  });

  app.patch("/v3/auth/me", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const name = optionalString(body, "name");
    const avatarUrl = optionalString(body, "avatar_url");
    const bio = optionalString(body, "bio");
    const user = await deps.accounts.updateProfile(principalOf(request), {
      ...(name === undefined ? {} : { displayName: name }),
      ...(avatarUrl === undefined ? {} : { avatarUrl }),
      ...(bio === undefined ? {} : { bio }),
    });
    return { user };
  });

  app.post("/v3/auth/logout", { preHandler: authenticate }, async (_request, reply) => {
    await deps.accounts.logout();
    return reply.status(204).send();
  });

  app.post("/v3/auth/password/change", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    await deps.accounts.changePassword(principalOf(request), {
      oldPassword: requireString(body, "old_password"),
      newPassword: requireString(body, "new_password"),
    });
    return { status: "ok" };
  });

  app.post("/v3/auth/password/change-by-refresh-token", async (request) => {
    const body = requireObject(request.body);
    await deps.accounts.changePasswordByRefreshToken({
      userId: requireString(body, "user_id"),
      refreshToken: requireString(body, "refresh_token"),
      oldPassword: requireString(body, "old_password"),
      newPassword: requireString(body, "new_password"),
    });
    return { status: "ok" };
  });

  app.get("/v3/auth/uins", { preHandler: authenticate }, async (request) => {
    return { items: await deps.accounts.listUins(principalOf(request)) };
  });

  app.post("/v3/auth/switch", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const result = await deps.accounts.switchUin(
      principalOf(request),
      requireString(body, "uin_id"),
      readLoginWay(body) ?? 0,
    );
    return { jwt_token: result.token };
  });

  app.post("/v3/auth/cli/approve", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    await deps.cli.approve(principalOf(request), requireString(body, "user_code"));
    return { status: "approved" };
  });

  app.post("/v3/auth/cli/deny", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    await deps.cli.deny(principalOf(request), requireString(body, "user_code"));
    return { status: "denied" };
  });

  app.post("/internal/v3/identity/introspect", { preHandler: authenticate }, async (request) => {
    return principalResponse(principalOf(request));
  });

  app.post("/internal/v3/auth/obo-token", async (request) => {
    if (deps.serviceIdentitySecret === undefined) {
      throw new AppError("not_implemented", 501, "service_identity_not_configured");
    }
    verifyServiceIdentity(request.headers["x-knowledge-identity"] as string | undefined, deps.serviceIdentitySecret);
    const body = requireObject(request.body);
    const uin = optionalInteger(body, "uin");
    if (uin === undefined || uin <= 0) {
      throw new AppError("invalid_argument", 400, "uin_required");
    }
    const result = await deps.obo.issue({
      uinId: uin,
      ...(optionalString(body, "audience") === undefined
        ? {}
        : { audience: optionalString(body, "audience") as string }),
      ...(optionalString(body, "scope") === undefined
        ? {}
        : { scope: optionalString(body, "scope") as string }),
    });
    return { jwt_token: result.token, expired_at: result.expiresAt };
  });
}

function loginResponse(result: LoginResult): Record<string, unknown> {
  switch (result.status) {
    case "success":
      return {
        login_status: "success",
        jwt_token: result.token,
        refresh_token: result.refreshToken,
        user_id: result.user.id,
        user_info: result.user,
        uin: result.uin,
        org: result.org,
      };
    case "choose_uin":
      return {
        login_status: "choose_uin",
        user_id: result.userId,
        refresh_token: result.refreshToken,
        uins: result.uins,
      };
    case "register":
      return { login_status: "register", register_token: result.registerToken };
    case "not_registered":
      return { login_status: "not_registered" };
  }
}

function domainName(body: Record<string, unknown>): { domainName?: string } {
  const value = optionalString(body, "domain_name");
  return value === undefined ? {} : { domainName: value };
}

const LOGIN_WAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 100];

function readLoginWay(body: Record<string, unknown>): LoginWay | undefined {
  const value = optionalInteger(body, "login_way");
  if (value === undefined) {
    return undefined;
  }
  if (!LOGIN_WAYS.includes(value)) {
    throw new AppError("invalid_argument", 400, "invalid_login_way");
  }
  return value as LoginWay;
}

function readChannel(body: Record<string, unknown>): "email" | "phone" {
  const value = body.channel;
  if (value !== "email" && value !== "phone") {
    throw new AppError("invalid_argument", 400, "channel must be email or phone");
  }
  return value;
}

function principalResponse(principal: Principal): Record<string, unknown> {
  return {
    valid: true,
    kind: principal.kind,
    user_id: principal.userId,
    org_id: principal.orgId,
    uin_id: principal.uinId,
    employee_id: principal.employeeId,
    sys_role: principal.sysRole ?? null,
  };
}
