import { describe, expect, it } from "vitest";
import { AuthService } from "../src/application/auth-service.js";
import { CliAuthService } from "../src/application/cli-auth-service.js";
import { OAuthService } from "../src/application/oauth-service.js";
import { OboService } from "../src/application/obo-service.js";
import type { JwtClaims } from "../src/domain/auth.js";
import type { OAuthProvider } from "../src/application/external-ports.js";
import { createFakes, type Fakes } from "./fakes.js";

function decodePayload(token: string): JwtClaims {
  const payload = token.split(".")[1] as string;
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JwtClaims;
}

async function baseFakes(): Promise<Fakes> {
  const fakes = createFakes();
  await fakes.loginSettings.createLoginSetting({
    domainName: "localhost",
    path: null,
    env: null,
    isEnableWechat: true,
    isEnableWechatcom: true,
    isEnablePhone: false,
    isEnableEmail: true,
    isEnablePassword: true,
    title: null,
    imageUrl: null,
    appId: "wx-app",
    appIdCom: "wx-corp",
    agentId: "42",
    allowRegister: true,
    issuer: "corekg",
    authKey: null,
    loginUrl: null,
    githubClientId: "gh-client",
    config: {
      github_client_secret: "gh-secret",
      wechat_web_secret: "wx-secret",
      wechat_com_secret: "corp-secret",
    },
  });
  await fakes.loginSettings.upsertJwtSetting({
    id: 0,
    issuer: "corekg",
    secret: "test-secret",
    expireSeconds: 1728000,
    audience: "user",
    status: "active",
  });
  return fakes;
}

async function seedAccount(fakes: Fakes) {
  const user = await fakes.identity.createUser({ email: "a@example.com" });
  const org = await fakes.organizations.createOrganization("Org");
  const uin = await fakes.identity.createUin({
    userId: user.id,
    orgId: org.id,
    subjectType: "company",
    issuer: "corekg",
    name: "A",
  });
  const employee = await fakes.organizations.createEmployee({
    orgId: org.id,
    userId: user.id,
    uinId: uin.id,
    sysRole: "sys_admin",
  });
  return { user, org, uin, employee };
}

function githubProvider(externalId = "ext-1"): OAuthProvider {
  return {
    buildAuthorizeUrl: () => "https://github.com/login/oauth/authorize?state=s",
    exchangeCode: async () => ({
      provider: "github",
      externalId,
      displayName: "Octo",
      email: "octo@example.com",
    }),
  };
}

function oauthService(fakes: Fakes, provider: OAuthProvider = githubProvider()): OAuthService {
  return new OAuthService({
    identity: fakes.identity,
    authRepository: fakes.auth,
    loginSettings: fakes.loginSettings,
    tokens: fakes.deps.tokens,
    providers: { github: provider },
    accounts: new AuthService(fakes.deps),
  });
}

describe("OAuthService", () => {
  it("rejects an unknown or expired oauth state", async () => {
    const fakes = await baseFakes();
    await expect(
      oauthService(fakes).login("github", { code: "c", state: "missing" }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("refuses to register a provider email that already has an account", async () => {
    const fakes = await baseFakes();
    await fakes.identity.createUser({ email: "octo@example.com" });
    const service = oauthService(fakes);
    const { state } = await service.authorizeUrl("github", {
      domainName: "localhost",
      redirectUri: "https://x/cb",
    });
    const result = await service.login("github", { code: "c", state });
    if (result.status !== "register") {
      throw new Error("expected register");
    }

    await expect(
      service.register({
        registerToken: result.registerToken,
        identify: "octo@example.com",
        name: "Octo",
      }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("returns register for an unbound provider identity when registration is allowed", async () => {
    const fakes = await baseFakes();
    const service = oauthService(fakes);
    const { state } = await service.authorizeUrl("github", {
      domainName: "localhost",
      redirectUri: "https://x/cb",
    });

    const result = await service.login("github", { code: "c", state });

    expect(result.status).toBe("register");
    if (result.status !== "register") {
      return;
    }
    const registered = await service.register({
      registerToken: result.registerToken,
      identify: "octo@example.com",
      name: "Octo",
    });
    expect(registered.status).toBe("success");
    expect(fakes.created.org?.name).toBe("Octo");
    expect(
      await fakes.identity.findExternalIdentity("github", "ext-1"),
    ).toMatchObject({ userId: fakes.created.user?.id });
  });

  it("logs in a bound provider identity", async () => {
    const fakes = await baseFakes();
    const account = await seedAccount(fakes);
    await fakes.identity.createExternalIdentity({
      provider: "github",
      externalId: "ext-1",
      userId: account.user.id,
    });
    const service = oauthService(fakes);
    const { state } = await service.authorizeUrl("github", {
      domainName: "localhost",
      redirectUri: "https://x/cb",
    });

    const result = await service.login("github", { code: "c", state });

    expect(result.status).toBe("success");
    if (result.status === "success") {
      expect(decodePayload(result.token).l).toBe(6);
      expect(result.uin.orgId).toBe(account.org.publicId);
    }
  });

  it("returns 501 when the provider is not configured", async () => {
    const fakes = await baseFakes();
    const service = new OAuthService({
      identity: fakes.identity,
      authRepository: fakes.auth,
      loginSettings: fakes.loginSettings,
      tokens: fakes.deps.tokens,
      providers: {},
      accounts: new AuthService(fakes.deps),
    });
    await expect(
      service.authorizeUrl("github", { domainName: "localhost", redirectUri: "https://x/cb" }),
    ).rejects.toMatchObject({ code: "not_implemented", status: 501 });
  });
});

describe("OboService", () => {
  it("mints a 15-minute obo token with login way 0", async () => {
    const fakes = await baseFakes();
    const account = await seedAccount(fakes);
    const service = new OboService({
      identity: fakes.identity,
      loginSettings: fakes.loginSettings,
      tokens: fakes.deps.tokens,
    });

    const { token } = await service.issue({ uinId: account.uin.id, audience: "kg_open_coze" });
    const claims = decodePayload(token);

    expect(claims.l).toBe(0);
    expect(claims.e - claims.t).toBe(900);
    expect(claims.a).toBe("user");
    expect(claims.c).toBe(account.uin.id);
  });

  it("rejects an audience other than kg_open_coze", async () => {
    const fakes = await baseFakes();
    const account = await seedAccount(fakes);
    const service = new OboService({
      identity: fakes.identity,
      loginSettings: fakes.loginSettings,
      tokens: fakes.deps.tokens,
    });
    await expect(
      service.issue({ uinId: account.uin.id, audience: "other" }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("CliAuthService", () => {
  it("polls an approved cli session and returns the key once", async () => {
    const fakes = await baseFakes();
    const account = await seedAccount(fakes);
    const cli = new CliAuthService({
      authRepository: fakes.auth,
      tokens: fakes.deps.tokens,
    });
    const principal = {
      kind: "user" as const,
      userId: account.user.id,
      orgId: account.org.id,
      uinId: account.uin.id,
      employeeId: account.employee.id,
      sysRole: "sys_admin" as const,
    };

    const { deviceCode, userCode, expiresIn, interval } = await cli.start();
    expect(expiresIn).toBe(600);
    expect(interval).toBeGreaterThan(0);
    expect((await cli.poll(deviceCode)).status).toBe("pending");

    await cli.approve(principal, userCode);
    const approved = await cli.poll(deviceCode);
    expect(approved.status).toBe("approved");
    expect(approved.apiKey).toMatch(/^yg-[0-9a-f]{32}$/);

    expect((await cli.poll(deviceCode)).status).toBe("denied");
  });

  it("refuses to approve a denied or unknown session", async () => {
    const fakes = await baseFakes();
    const account = await seedAccount(fakes);
    const cli = new CliAuthService({
      authRepository: fakes.auth,
      tokens: fakes.deps.tokens,
    });
    const principal = {
      kind: "user" as const,
      userId: account.user.id,
      orgId: account.org.id,
      uinId: account.uin.id,
      employeeId: account.employee.id,
    };

    await expect(cli.approve(principal, "MISSING")).rejects.toMatchObject({ status: 404 });

    const { userCode } = await cli.start();
    await cli.deny(principal, userCode);
    await expect(cli.approve(principal, userCode)).rejects.toMatchObject({ status: 404 });
  });
});
