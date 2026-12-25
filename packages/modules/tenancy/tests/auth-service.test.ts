import { beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../src/application/auth-service.js";
import type { JwtClaims } from "../src/domain/auth.js";
import { hashToken } from "../src/domain/auth.js";
import { hashOtp } from "../src/infrastructure/tokens.js";
import { hashPassword } from "../src/infrastructure/password-hasher.js";
import { createFakes, type Fakes } from "./fakes.js";

interface Seeded {
  fakes: Fakes;
  service: AuthService;
  user: Awaited<ReturnType<Fakes["identity"]["createUser"]>>;
  uins: Array<{
    uinPublicId: string;
    orgPublicId: string;
    uinId: number;
    orgId: number;
    employeeId: number;
  }>;
}

async function seed(orgCount = 1): Promise<Seeded> {
  const fakes = createFakes();
  const user = await fakes.identity.createUser({
    email: "a@example.com",
    passwordHash: await hashPassword("correct horse"),
  });
  const uins: Seeded["uins"] = [];

  for (let index = 1; index <= orgCount; index += 1) {
    const org = await fakes.organizations.createOrganization(`Org ${index}`);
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
      orgPublicId: org.publicId,
      uinId: uin.id,
      orgId: org.id,
      employeeId: employee.id,
    });
  }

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
    allowRegister: true,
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

  return { fakes, service: new AuthService(fakes.deps), user, uins };
}

function decodePayload(token: string): JwtClaims {
  const payload = token.split(".")[1] as string;
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JwtClaims;
}

describe("AuthService", () => {
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await seed(1);
  });

  it("logs in with the right password and returns the legacy-compatible claim shape", async () => {
    const result = await seeded.service.loginWithPassword({
      username: "a@example.com",
      password: "correct horse",
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }
    const claims = decodePayload(result.token);
    expect(claims).toMatchObject({ c: seeded.uins[0]?.uinId, i: "corekg", a: "user", l: 8 });
    expect(claims.e).toBe(claims.exp);
    expect(result.uin.orgId).toBe(seeded.uins[0]?.orgPublicId);
    expect(result.user.email).toBe("a@example.com");
  });

  it("returns choose_uin for a user with two organizations", async () => {
    seeded = await seed(2);

    const result = await seeded.service.loginWithPassword({
      username: "a@example.com",
      password: "correct horse",
    });

    expect(result.status).toBe("choose_uin");
    if (result.status !== "choose_uin") {
      return;
    }
    expect(result.uins.map((uin) => uin.orgId)).toEqual(
      seeded.uins.map((uin) => uin.orgPublicId),
    );
    expect(result.userId).toBe(seeded.user.publicId);
  });

  it("does not reveal whether the user exists", async () => {
    await expect(
      seeded.service.loginWithPassword({ username: "none@example.com", password: "x" }),
    ).rejects.toMatchObject({ code: "unauthenticated", message: "invalid_credentials" });
  });

  it("runs the password hasher for unknown users too", async () => {
    const calls: Array<{ password: string; hash: string }> = [];
    const service = new AuthService({
      ...seeded.fakes.deps,
      passwords: {
        hash: seeded.fakes.deps.passwords.hash,
        verify: async (password, hash) => {
          calls.push({ password, hash });
          return false;
        },
      },
    });

    await expect(
      service.loginWithPassword({ username: "ghost@example.com", password: "x" }),
    ).rejects.toMatchObject({ code: "unauthenticated" });
    expect(calls).toHaveLength(1);

    await expect(
      seeded.service.loginWithPassword({ username: "a@example.com", password: "wrong" }),
    ).rejects.toMatchObject({ code: "unauthenticated", message: "invalid_credentials" });
  });

  it("rejects a reused or expired code", async () => {
    await seeded.fakes.auth.insertVerificationCode({
      scene: "login",
      channel: "email",
      identifier: "a@example.com",
      codeHash: hashOtp("123456"),
      expiresAt: new Date(Date.now() + 60_000),
    });

    const first = await seeded.service.loginWithEmailCode({
      email: "a@example.com",
      code: "123456",
    });
    expect(first.status).toBe("success");

    await expect(
      seeded.service.loginWithEmailCode({ email: "a@example.com", code: "123456" }),
    ).rejects.toMatchObject({ status: 401 });

    await seeded.fakes.auth.insertVerificationCode({
      scene: "login",
      channel: "email",
      identifier: "a@example.com",
      codeHash: hashOtp("654321"),
      expiresAt: new Date(Date.now() - 1_000),
    });
    await expect(
      seeded.service.loginWithEmailCode({ email: "a@example.com", code: "654321" }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("blocks after five failed password attempts", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        seeded.service.loginWithPassword({ username: "a@example.com", password: "wrong" }),
      ).rejects.toMatchObject({ status: 401 });
    }

    await expect(
      seeded.service.loginWithPassword({ username: "a@example.com", password: "wrong" }),
    ).rejects.toMatchObject({ code: "rate_limited", status: 429 });
  });

  it("resets a password with a valid code and rejects a wrong one", async () => {
    await seeded.fakes.auth.insertVerificationCode({
      scene: "reset",
      channel: "email",
      identifier: "a@example.com",
      codeHash: hashOtp("123456"),
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(
      seeded.service.resetPassword({
        channel: "email",
        identifier: "a@example.com",
        code: "000000",
        newPassword: "new password 123",
      }),
    ).rejects.toMatchObject({ status: 401 });

    await seeded.service.resetPassword({
      channel: "email",
      identifier: "a@example.com",
      code: "123456",
      newPassword: "new password 123",
    });

    await expect(
      seeded.service.loginWithPassword({ username: "a@example.com", password: "correct horse" }),
    ).rejects.toMatchObject({ status: 401 });
    const result = await seeded.service.loginWithPassword({
      username: "a@example.com",
      password: "new password 123",
    });
    expect(result.status).toBe("success");
  });

  it("changes the password only when the old one matches", async () => {
    const principal = {
      kind: "user" as const,
      userId: seeded.user.id,
      orgId: seeded.uins[0]?.orgId as number,
      uinId: seeded.uins[0]?.uinId as number,
      employeeId: seeded.uins[0]?.employeeId as number,
    };

    await expect(
      seeded.service.changePassword(principal, {
        oldPassword: "wrong",
        newPassword: "another password",
      }),
    ).rejects.toMatchObject({ status: 401 });

    await seeded.service.changePassword(principal, {
      oldPassword: "correct horse",
      newPassword: "another password",
    });
    const result = await seeded.service.loginWithPassword({
      username: "a@example.com",
      password: "another password",
    });
    expect(result.status).toBe("success");
  });

  it("changes the initial password with a valid refresh token", async () => {
    await seeded.fakes.auth.upsertRefreshToken(
      seeded.user.id,
      hashToken("refresh-token"),
      new Date(Date.now() + 60_000),
    );

    await expect(
      seeded.service.changePasswordByRefreshToken({
        userId: seeded.user.publicId,
        refreshToken: "wrong-token",
        oldPassword: "correct horse",
        newPassword: "another password",
      }),
    ).rejects.toMatchObject({ status: 401 });

    await expect(
      seeded.service.changePasswordByRefreshToken({
        userId: seeded.user.publicId,
        refreshToken: "refresh-token",
        oldPassword: "wrong",
        newPassword: "another password",
      }),
    ).rejects.toMatchObject({ status: 401 });

    await seeded.service.changePasswordByRefreshToken({
      userId: seeded.user.publicId,
      refreshToken: "refresh-token",
      oldPassword: "correct horse",
      newPassword: "another password",
    });
    const result = await seeded.service.loginWithPassword({
      username: "a@example.com",
      password: "another password",
    });
    expect(result.status).toBe("success");
  });

  it("returns the caller identity and default role", async () => {
    const uin = seeded.uins[0];
    const whoami = await seeded.service.me({
      kind: "user",
      userId: seeded.user.id,
      orgId: uin?.orgId as number,
      uinId: uin?.uinId as number,
      employeeId: uin?.employeeId as number,
      sysRole: "sys_admin",
    });

    expect(whoami.user.id).toBe(seeded.user.publicId);
    expect(whoami.uin.orgId).toBe(uin?.orgPublicId);
    expect(whoami.roles).toEqual(["sys_admin"]);
  });

  it("rejects a disabled provider and an unknown domain", async () => {
    const setting = (await seeded.fakes.loginSettings.listLoginSettings())[0];
    await seeded.fakes.loginSettings.updateLoginSetting(setting?.id as number, {
      isEnablePassword: false,
    });
    await expect(
      seeded.service.loginWithPassword({ username: "a@example.com", password: "correct horse" }),
    ).rejects.toMatchObject({ code: "permission_denied", message: "provider_disabled" });

    await expect(
      seeded.service.loginWithPassword({
        username: "a@example.com",
        password: "correct horse",
        domainName: "other.example.com",
      }),
    ).rejects.toMatchObject({ code: "not_found", message: "login_setting_not_found" });
  });

  it("returns not_registered when registration is allowed but the account has no org", async () => {
    const user = await seeded.fakes.identity.createUser({
      email: "new@example.com",
      passwordHash: await hashPassword("correct horse"),
    });
    expect(user.id).toBeGreaterThan(0);
    const result = await seeded.service.loginWithPassword({
      username: "new@example.com",
      password: "correct horse",
    });
    expect(result).toEqual({ status: "not_registered" });
  });

  it("sends a reset code through the configured provider and hides unknown accounts", async () => {
    await seeded.fakes.loginSettings.upsertIntegrationSetting("smtp", {
      addr: "smtp.example.com:465",
      username: "u",
      password: "p",
      nickname: "CoreKG",
      from: "no-reply@example.com",
    });

    await seeded.service.sendResetCode({ channel: "email", identifier: "a@example.com" });
    expect(seeded.fakes.sentEmails).toHaveLength(1);
    expect(seeded.fakes.sentEmails[0]?.email).toBe("a@example.com");

    await seeded.service.sendResetCode({ channel: "email", identifier: "ghost@example.com" });
    expect(seeded.fakes.sentEmails).toHaveLength(1);
  });

  it("returns 501 when the reset provider is not configured", async () => {
    await expect(
      seeded.service.sendResetCode({ channel: "email", identifier: "a@example.com" }),
    ).rejects.toMatchObject({ code: "not_implemented", status: 501 });
  });

  it("rejects reset tokens for unknown accounts without revealing them", async () => {
    await seeded.fakes.auth.insertVerificationCode({
      scene: "reset",
      channel: "email",
      identifier: "ghost@example.com",
      codeHash: hashOtp("123456"),
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(
      seeded.service.resetPassword({
        channel: "email",
        identifier: "ghost@example.com",
        code: "123456",
        newPassword: "new password 123",
      }),
    ).rejects.toMatchObject({ status: 401 });
  });
});
