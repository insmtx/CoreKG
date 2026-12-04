import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { ApiKeyService } from "../src/application/api-key-service.js";
import { AuthService } from "../src/application/auth-service.js";
import { BootstrapService } from "../src/application/bootstrap-service.js";
import { CliAuthService } from "../src/application/cli-auth-service.js";
import { DepartmentService } from "../src/application/department-service.js";
import { LoginSettingService } from "../src/application/login-setting-service.js";
import { MemberService } from "../src/application/member-service.js";
import { OAuthService } from "../src/application/oauth-service.js";
import { OboService } from "../src/application/obo-service.js";
import { scryptPasswordHasher } from "../src/infrastructure/password-hasher.js";
import { authTokens } from "../src/infrastructure/tokens.js";
import { createAuthenticator } from "../src/interfaces/authentication.js";
import { registerApiKeyRoutes } from "../src/interfaces/api-key.routes.js";
import { registerAuthRoutes } from "../src/interfaces/auth.routes.js";
import { registerBootstrapRoutes } from "../src/interfaces/bootstrap.routes.js";
import { registerDepartmentRoutes } from "../src/interfaces/department.routes.js";
import { registerLoginSettingRoutes } from "../src/interfaces/login-setting.routes.js";
import { registerMemberRoutes } from "../src/interfaces/member.routes.js";
import { TenancyModule } from "../src/module.js";
import { createFakes, type Fakes } from "./fakes.js";

interface TestApp {
  app: ReturnType<typeof createServer>;
  fakes: Fakes;
}

async function createTestApp(): Promise<TestApp> {
  const fakes = createFakes();
  const accounts = new AuthService(fakes.deps);
  const oauth = new OAuthService({
    identity: fakes.identity,
    authRepository: fakes.auth,
    loginSettings: fakes.loginSettings,
    tokens: authTokens,
    providers: {},
    accounts,
  });
  const services = {
    accounts,
    oauth,
    cli: new CliAuthService({ authRepository: fakes.auth, tokens: authTokens }),
    obo: new OboService({
      identity: fakes.identity,
      loginSettings: fakes.loginSettings,
      tokens: authTokens,
    }),
    apiKeys: new ApiKeyService({ auth: fakes.auth, tokens: authTokens }),
    bootstrap: new BootstrapService({
      organizations: fakes.organizations,
      loginSettings: fakes.loginSettings,
      passwords: scryptPasswordHasher,
      transactions: fakes.deps.transactions,
    }),
    members: new MemberService({
      identity: fakes.identity,
      organizations: fakes.organizations,
      passwords: scryptPasswordHasher,
      transactions: fakes.deps.transactions,
    }),
    departments: new DepartmentService({
      organizations: fakes.organizations,
      transactions: fakes.deps.transactions,
    }),
    settings: new LoginSettingService({ loginSettings: fakes.loginSettings }),
  };
  const authenticator = createAuthenticator(accounts);
  const app = createServer({
    service: "tenancy-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerAuthRoutes(app, {
    accounts: services.accounts,
    oauth: services.oauth,
    cli: services.cli,
    obo: services.obo,
    authenticator,
  });
  registerBootstrapRoutes(app, { bootstrap: services.bootstrap });
  registerMemberRoutes(app, { members: services.members, authenticator });
  registerDepartmentRoutes(app, { departments: services.departments, authenticator });
  registerLoginSettingRoutes(app, { settings: services.settings, authenticator });
  registerApiKeyRoutes(app, { apiKeys: services.apiKeys, authenticator });
  return { app, fakes };
}

async function bootstrapAdmin(app: ReturnType<typeof createServer>): Promise<void> {
  const response = await app.inject({
    method: "POST",
    url: "/v3/bootstrap",
    payload: {
      org_name: "Acme",
      admin_email: "admin@example.com",
      admin_password: "adminpass",
    },
  });
  expect(response.statusCode).toBe(204);
}

async function login(app: ReturnType<typeof createServer>, username: string, password: string) {
  return app.inject({
    method: "POST",
    url: "/v3/auth/login/password",
    payload: { username, password },
  });
}

const apps: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function start() {
  const { app, fakes } = await createTestApp();
  apps.push(app);
  return { app, fakes };
}

describe("tenancy routes", () => {
  it("returns 401 for missing or bad credentials", async () => {
    const { app } = await start();

    expect((await app.inject({ method: "GET", url: "/v3/auth/me" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v3/auth/me",
          headers: { authorization: "Bearer nope" },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("returns 501 when an OAuth provider is not configured", async () => {
    const { app } = await start();
    await bootstrapAdmin(app);

    const response = await app.inject({
      method: "GET",
      url: "/v3/auth/oauth/github/url?redirect_uri=https%3A%2F%2Fexample.com%2Fcb",
    });

    expect(response.statusCode).toBe(501);
  });

  it("hides provider secrets from the public settings route", async () => {
    const { app } = await start();
    await bootstrapAdmin(app);

    const response = await app.inject({
      method: "GET",
      url: "/v3/auth/settings?domain_name=localhost",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty("config");
    expect(response.json()).toMatchObject({ isEnablePassword: true });
  });

  it("logs in with a password, reads /me and refuses to bootstrap twice", async () => {
    const { app } = await start();
    await bootstrapAdmin(app);

    const loginResponse = await login(app, "admin@example.com", "adminpass");
    expect(loginResponse.statusCode).toBe(200);
    const body = loginResponse.json();
    expect(body).toMatchObject({ login_status: "success", user_id: expect.any(String) });
    expect(body.jwt_token.split(".")).toHaveLength(3);

    const me = await app.inject({
      method: "GET",
      url: "/v3/auth/me",
      headers: { authorization: `Bearer ${body.jwt_token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ roles: [expect.any(String)] });

    const second = await app.inject({
      method: "POST",
      url: "/v3/bootstrap",
      payload: {
        org_name: "Other",
        admin_email: "other@example.com",
        admin_password: "otherpass",
      },
    });
    expect(second.statusCode).toBe(409);
  });

  it("requires sys_admin for login-setting writes", async () => {
    const { app } = await start();
    await bootstrapAdmin(app);
    const adminToken = (await login(app, "admin@example.com", "adminpass")).json().jwt_token;

    const created = await app.inject({
      method: "POST",
      url: "/v3/members",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { email: "worker@example.com", name: "Worker", password: "workerpass" },
    });
    expect(created.statusCode).toBe(200);

    const workerToken = (await login(app, "worker@example.com", "workerpass")).json().jwt_token;
    const denied = await app.inject({
      method: "POST",
      url: "/v3/admin/login-settings",
      headers: { authorization: `Bearer ${workerToken}` },
      payload: { domain_name: "worker.example.com" },
    });
    expect(denied.statusCode).toBe(403);

    const allowed = await app.inject({
      method: "POST",
      url: "/v3/admin/login-settings",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { domain_name: "admin.example.com", is_enable_password: true },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it("rejects invalid enum and date inputs at the edge", async () => {
    const { app } = await start();
    await bootstrapAdmin(app);
    const token = (await login(app, "admin@example.com", "adminpass")).json().jwt_token;
    const headers = { authorization: `Bearer ${token}` };

    const badRole = await app.inject({
      method: "POST",
      url: "/v3/members",
      headers,
      payload: { email: "r@example.com", name: "R", password: "longenough", sys_role: "root" },
    });
    expect(badRole.statusCode).toBe(400);
    expect(badRole.json().message).toBe("invalid_sys_role");

    const badDate = await app.inject({
      method: "POST",
      url: "/v3/api-keys",
      headers,
      payload: { name: "ci", expires_at: "not-a-date" },
    });
    expect(badDate.statusCode).toBe(400);
    expect(badDate.json().message).toBe("invalid_expires_at");
  });

  it("registers the whole module without duplicate routes", async () => {
    const app = createServer({
      service: "tenancy-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    apps.push(app);

    expect(() =>
      TenancyModule.register?.(app, {
        config: {
          service: "tenancy-test",
          host: "127.0.0.1",
          port: 0,
          env: "test",
          logLevel: "silent",
        },
        logger: app.log,
        db: {} as never,
      }),
    ).not.toThrow();
  });

  it("rejects a direct OBO call without a service identity", async () => {
    const { app } = await start();

    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/auth/obo-token",
      payload: { uin: 1 },
    });

    expect(response.statusCode).toBe(501);
  });
});
