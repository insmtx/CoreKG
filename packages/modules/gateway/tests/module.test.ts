import { sql } from "kysely";
import { beforeAll, expect, it } from "vitest";
import { createApplication, type Application, type ModuleDefinition } from "@corekg/framework";
import { createGatewayModule } from "../src/module.js";
import { describeDb, useTestDb } from "./support/db.js";

const ORG = 200;
const KEY = 901;

describeDb("gateway module hooks", () => {
  const db = useTestDb();
  let app: Application;

  beforeAll(async () => {
    await sql`insert into organizations (id, public_id, name)
      values (${ORG}, 'org000000200', 'org')`.execute(db());

    const echo: ModuleDefinition = {
      name: "echo",
      register(server) {
        server.get("/v3/echo", async () => ({ ok: true }));
        server.get("/api/echo", async () => ({ ok: true }));
      },
    };
    app = createApplication({
      config: {
        service: "gateway-test",
        host: "127.0.0.1",
        port: 0,
        env: "test",
        logLevel: "silent",
      },
      modules: [
        createGatewayModule({
          authenticator: () => ({
            async authenticate() {},
            principalOf: (request) => {
              const header = request.headers["x-test-key"];
              return {
                orgId: ORG,
                apiKeyId: typeof header === "string" && header !== "" ? Number(header) : KEY,
                namespaceId: 42,
              };
            },
          }),
          rateLimit: 2,
          windowSeconds: 60,
        }),
        echo,
      ],
      db: db(),
    });
  });

  it("answers 429 with retry-after once the window fills", async () => {
    const first = await app.app.inject({ method: "GET", url: "/v3/echo" });
    const second = await app.app.inject({ method: "GET", url: "/v3/echo" });
    const third = await app.app.inject({ method: "GET", url: "/v3/echo" });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(third.statusCode).toBe(429);
    expect(third.headers["retry-after"]).toBeDefined();
    expect(third.json()).toMatchObject({ code: "rate_limited" });

    // onResponse writes the call log after the response is sent, so inject()
    // can resolve before the last row lands.
    const countLogs = async () => {
      const logs = await sql<{ count: string }>`
        select count(*)::text as count from api_call_logs
      `.execute(db());
      return logs.rows[0]?.count;
    };
    await expect.poll(countLogs).toBe("3");
    const scopes = await sql<{ namespace_id: string }>`
      select distinct namespace_id from api_call_logs
    `.execute(db());
    expect(scopes.rows).toEqual([{ namespace_id: "42" }]);
  });

  it("limits and logs API-key calls to the public /api facade", async () => {
    const headers = { "x-test-key": "902" };
    const results = [];
    for (let index = 0; index < 3; index += 1) {
      results.push(await app.app.inject({ method: "GET", url: "/api/echo", headers }));
    }

    expect(results.map((item) => item.statusCode)).toEqual([200, 200, 429]);
    expect(results[2]?.headers["retry-after"]).toBeDefined();

    await expect
      .poll(async () => {
        const logs = await sql<{ count: string; path: string }>`
          select count(*)::text as count, min(path) as path
          from api_call_logs where api_key_id = 902
        `.execute(db());
        return logs.rows[0];
      })
      .toEqual({ count: "3", path: "/api/echo" });
  });
});
