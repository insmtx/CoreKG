import { describe, expect, it } from "vitest";
import type { Principal } from "../src/domain/auth.js";
import { LoginSettingService } from "../src/application/login-setting-service.js";
import { createFakes } from "./fakes.js";

const admin: Principal = {
  kind: "user",
  userId: 1,
  orgId: 1,
  uinId: 1,
  employeeId: 1,
  sysRole: "sys_admin",
};

function serviceFor() {
  const fakes = createFakes();
  return { fakes, service: new LoginSettingService({ loginSettings: fakes.loginSettings }) };
}

describe("LoginSettingService", () => {
  it("never returns provider secrets from the public settings", async () => {
    const { service } = serviceFor();
    await service.create(admin, {
      domainName: "app.example.com",
      isEnableWechat: true,
      wechatWebSecret: "wx-secret",
      githubClientSecret: "gh-secret",
    });

    const settings = await service.publicSettings("app.example.com");

    expect(JSON.stringify(settings)).not.toContain("wx-secret");
    expect(JSON.stringify(settings)).not.toContain("wechat_web_secret");
    expect(settings).not.toHaveProperty("config");
  });

  it("resolves the longest path prefix", async () => {
    const { service } = serviceFor();
    await service.create(admin, { domainName: "app.example.com", title: "default" });
    await service.create(admin, { domainName: "app.example.com", path: "/a", title: "a" });
    await service.create(admin, { domainName: "app.example.com", path: "/a/b", title: "ab" });

    expect((await service.publicSettings("app.example.com", "/a/b/c")).title).toBe("ab");
    expect((await service.publicSettings("APP.EXAMPLE.COM", "/a/x")).title).toBe("a");
    expect((await service.publicSettings("app.example.com", "/other")).title).toBe("default");
  });

  it("stores secrets write-only and exposes only has_* flags", async () => {
    const { service } = serviceFor();
    await service.create(admin, {
      domainName: "app.example.com",
      wechatComSecret: "corp-secret",
    });

    const [dto] = await service.list(admin);

    expect(dto?.hasWechatComSecret).toBe(true);
    expect(dto?.hasWechatWebSecret).toBe(false);
    expect(JSON.stringify(dto)).not.toContain("corp-secret");
  });

  it("returns the rotated jwt secret once and masks it afterwards", async () => {
    const { service } = serviceFor();
    await service.upsertJwt(admin, { issuer: "corekg", expireSeconds: 1728000 });

    const { secret } = await service.rotateJwt(admin, "corekg");

    expect(secret).toHaveLength(64);
    const list = await service.listJwt(admin);
    expect(list[0]).not.toHaveProperty("secret");
    expect(JSON.stringify(list)).not.toContain(secret);
  });

  it("keeps an existing integration secret when it is not resubmitted", async () => {
    const { fakes, service } = serviceFor();
    await service.upsertIntegration(admin, "smtp", {
      addr: "smtp.example.com:587",
      username: "mailer",
      password: "super-secret",
      from: "noreply@example.com",
    });
    await service.upsertIntegration(admin, "smtp", { addr: "smtp2.example.com:587" });

    const stored = await fakes.loginSettings.findIntegrationSetting("smtp");
    expect(stored?.config).toMatchObject({
      addr: "smtp2.example.com:587",
      password: "super-secret",
    });
  });

  it("masks integration secrets and rejects non-admin reads", async () => {
    const { service } = serviceFor();
    await service.upsertIntegration(admin, "smtp", {
      addr: "smtp.example.com:587",
      username: "mailer",
      password: "super-secret",
      from: "noreply@example.com",
    });

    const [smtp] = await service.listIntegrations(admin);
    expect(smtp?.config).toMatchObject({ username: "mailer", password: "******" });
    expect(JSON.stringify(smtp)).not.toContain("super-secret");

    await expect(
      service.list({ ...admin, sysRole: "sys_employee" }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
