import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { createTenancyModule, TenancyModule } from "../src/module.js";

function server() {
  return createServer({
    service: "tenancy-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
}

describe("createTenancyModule", () => {
  it("skips tenancy without a database", async () => {
    const app = server();
    const module = createTenancyModule();
    module.register?.(app, {
      config: {
        service: "tenancy-test",
        host: "127.0.0.1",
        port: 0,
        env: "test",
        logLevel: "silent",
      },
      logger: app.log,
    });

    const response = await app.inject({ method: "GET", url: "/v3/auth/me" });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("boots with injected provider ports", async () => {
    const app = server();
    const module = createTenancyModule({
      sms: { sendVerifyCode: async () => undefined },
      email: { sendVerifyCode: async () => undefined },
      oauth: {},
    });

    module.register?.(app, {
      config: {
        service: "tenancy-test",
        host: "127.0.0.1",
        port: 0,
        env: "test",
        logLevel: "silent",
      },
      logger: app.log,
      db: {} as never,
    });
    await app.ready();

    expect(app.hasRoute({ method: "POST", url: "/v3/auth/login/password" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/internal/v3/identity/introspect" })).toBe(true);
    await app.close();
  });

  it("keeps the default export", () => {
    expect(TenancyModule.name).toBe("tenancy");
  });
});
