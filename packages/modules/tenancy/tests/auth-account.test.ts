import { describe, expect, it } from "vitest";
import { ApiKeyService } from "../src/application/api-key-service.js";
import { AuthService } from "../src/application/auth-service.js";
import type { JwtClaims } from "../src/domain/auth.js";
import { hashOtp } from "../src/infrastructure/tokens.js";
import { hashPassword } from "../src/infrastructure/password-hasher.js";
import { createFakes, type Fakes } from "./fakes.js";

interface Account {
  user: { id: number; publicId: string };
  uins: Array<{ uinPublicId: string; uinId: number; orgId: number; orgPublicId: string; employeeId: number }>;
}

async function baseFakes(allowRegister = true): Promise<Fakes> {
  const fakes = createFakes();
  await fakes.loginSettings.createLoginSetting({
    domainName: "localhost",
    path: null,
    env: null,
    isEnableWechat: false,
    isEnableWechatcom: false,
    isEnablePhone: true,
    isEnableEmail: true,
    isEnablePassword: true,
    title: null,
    imageUrl: null,
    appId: null,
    appIdCom: null,
    agentId: null,
    allowRegister,
    issuer: "corekg",
    authKey: null,
    loginUrl: null,
    githubClientId: null,
    config: {},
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

async function addAccount(fakes: Fakes, email: string, orgCount = 1): Promise<Account> {
  const user = await fakes.identity.createUser({
    email,
    passwordHash: await hashPassword("correct horse"),
  });
  const uins: Account["uins"] = [];
  for (let index = 1; index <= orgCount; index += 1) {
    const org = await fakes.organizations.createOrganization(`Org ${email} ${index}`);
    const uin = await fakes.identity.createUin({
      userId: user.id,
      orgId: org.id,
      subjectType: "company",
      issuer: "corekg",
      name: `U${index}`,
    });
    const employee = await fakes.organizations.createEmployee({
      orgId: org.id,
      userId: user.id,
      uinId: uin.id,
      sysRole: "sys_admin",
    });
    uins.push({
      uinPublicId: uin.publicId,
      uinId: uin.id,
      orgId: org.id,
      orgPublicId: org.publicId,
      employeeId: employee.id,
    });
  }
  return { user, uins };
}

function decodePayload(token: string): JwtClaims {
  const payload = token.split(".")[1] as string;
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JwtClaims;
}

function principalFor(account: Account) {
  const uin = account.uins[0];
  return {
    kind: "user" as const,
    userId: account.user.id,
    orgId: uin?.orgId as number,
    uinId: uin?.uinId as number,
    employeeId: uin?.employeeId as number,
    sysRole: "sys_admin" as const,
  };
}

describe("AuthService account lifecycle", () => {
  it("registers a user, a new org, its default workspace and a sys_admin employee", async () => {
    const fakes = await baseFakes();
    const service = new AuthService(fakes.deps);

    const result = await service.register({ email: "new@example.com", password: "longenough" });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    expect(fakes.created.org?.name).toBe("new@example.com");
    expect(fakes.created.employee?.sysRole).toBe("sys_admin");
    expect(fakes.created.workspace?.name).toBe("default");
    expect(result.org.name).toBe("new@example.com");
    expect(decodePayload(result.token)).toMatchObject({ a: "user", i: "corekg" });
  });

  it("creates a company and an individual UIN but lists only the company login", async () => {
    const fakes = await baseFakes();
    const service = new AuthService(fakes.deps);
    const result = await service.register({ email: "new@example.com", password: "longenough" });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const user = await fakes.identity.findUserByPublicId(result.user.id);
    const uins = await fakes.identity.listUins(user?.id as number);
    expect(uins.map((uin) => uin.subjectType).sort()).toEqual(["company", "individual"]);

    const principal = {
      kind: "user" as const,
      userId: user?.id as number,
      orgId: fakes.created.org?.id as number,
      uinId: uins.find((uin) => uin.subjectType === "company")?.id as number,
      employeeId: fakes.created.employee?.id as number,
    };
    expect(await service.listUins(principal)).toHaveLength(1);
  });

  it("rejects registration when the email exists or allow_register is false", async () => {
    const existing = await baseFakes();
    const existingService = new AuthService(existing.deps);
    await addAccount(existing, "taken@example.com");
    await expect(
      existingService.register({ email: "TAKEN@example.com", password: "longenough" }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });

    const closed = await baseFakes(false);
    const closedService = new AuthService(closed.deps);
    await expect(
      closedService.register({ email: "new@example.com", password: "longenough" }),
    ).rejects.toMatchObject({ code: "permission_denied", status: 403 });
  });

  it("chooses a uin only with a valid unused refresh token", async () => {
    const fakes = await baseFakes();
    const account = await addAccount(fakes, "a@example.com", 2);
    const service = new AuthService(fakes.deps);

    const login = await service.loginWithPassword({
      username: "a@example.com",
      password: "correct horse",
    });
    expect(login.status).toBe("choose_uin");
    if (login.status !== "choose_uin") {
      return;
    }

    const chosen = await service.chooseUin({
      userId: login.userId,
      refreshToken: login.refreshToken,
      uinPublicId: account.uins[1]?.uinPublicId as string,
    });
    expect(chosen.status).toBe("success");
    if (chosen.status === "success") {
      expect(decodePayload(chosen.token).c).toBe(account.uins[1]?.uinId);
    }

    await expect(
      service.chooseUin({
        userId: login.userId,
        refreshToken: login.refreshToken,
        uinPublicId: account.uins[1]?.uinPublicId as string,
      }),
    ).rejects.toMatchObject({ code: "unauthenticated", status: 401 });
  });

  it("switches to another uin only inside the caller user", async () => {
    const fakes = await baseFakes();
    const first = await addAccount(fakes, "a@example.com", 2);
    const second = await addAccount(fakes, "b@example.com", 1);
    const service = new AuthService(fakes.deps);

    const switched = await service.switchUin(
      principalFor(first),
      first.uins[1]?.uinPublicId as string,
    );
    expect(decodePayload(switched.token).c).toBe(first.uins[1]?.uinId);

    await expect(
      service.switchUin(principalFor(first), second.uins[0]?.uinPublicId as string),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("auto-provisions an OPO account for an unknown email code", async () => {
    const fakes = await baseFakes();
    const service = new AuthService(fakes.deps);
    await fakes.auth.insertVerificationCode({
      scene: "login",
      channel: "email",
      identifier: "opo@example.com",
      codeHash: hashOtp("123456"),
      expiresAt: new Date(Date.now() + 60_000),
    });

    const result = await service.loginWithEmailCode({ email: "opo@example.com", code: "123456" });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const claims = decodePayload(result.token);
    expect(claims.exp - claims.iat).toBe(365 * 24 * 60 * 60);
    expect(claims.l).toBe(1);
    expect(fakes.created.org?.name).toBe("opo@example.com");
  });

  it("restricts api key listing and disabling to sys_admin", async () => {
    const fakes = await baseFakes();
    const account = await addAccount(fakes, "keys@example.com");
    const service = new ApiKeyService(fakes.deps);
    const employee = { ...principalFor(account), sysRole: "sys_employee" as const };

    await expect(service.list(employee)).rejects.toMatchObject({ status: 403 });
    await expect(service.disable(employee, "missing")).rejects.toMatchObject({ status: 403 });
  });

  it("returns the api key plaintext once and stores only its hash", async () => {
    const fakes = await baseFakes();
    const account = await addAccount(fakes, "key@example.com");
    const service = new ApiKeyService(fakes.deps);

    const { apiKey, dto } = await service.create(principalFor(account), { name: "ci" });
    expect(apiKey).toMatch(/^yg-[0-9a-f]{32}$/);
    expect(dto).not.toHaveProperty("keyHash");

    const rows = await fakes.auth.listApiKeys(account.uins[0]?.orgId as number);
    expect(rows[0]?.keyHash).not.toBe(apiKey);
    expect(rows[0]?.keyPrefix).toBe(apiKey.slice(0, 8));

    await service.disable(principalFor(account), dto.id);
    expect((await fakes.auth.listApiKeys(account.uins[0]?.orgId as number))[0]?.status).toBe(
      "disabled",
    );
    await expect(service.disable(principalFor(account), "missing")).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
  });
});
