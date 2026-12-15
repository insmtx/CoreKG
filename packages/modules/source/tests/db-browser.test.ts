import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createServer,
  type AppServer,
  type ServerConfig,
} from "@corekg/framework";
import { registerDbBrowserRoutes } from "../src/interfaces/db-browser.routes.js";
import type { SourceConnector } from "../src/application/ports.js";
import type { Source } from "../src/domain/source.js";
import type { SourceService } from "../src/application/source-service.js";

const source: Source = {
  id: 7,
  publicId: "src1",
  orgId: 1,
  namespaceId: 2,
  spaceId: 2,
  sourceType: "database",
  name: "orders",
  config: { schema: "public" },
  syncMode: "manual",
  scheduleCron: "",
  syncStatus: "idle",
  lastSyncAt: null,
  status: "active",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

describe("source db browser routes", () => {
  let app: AppServer;
  let authorized: string[];
  let readArgs: unknown[];

  beforeAll(() => {
    authorized = [];
    readArgs = [];
    const connector: SourceConnector = {
      type: "database",
      validateConfig: (config) => {
        if ((config as { bad?: boolean }).bad === true) {
          throw new Error("bad_config");
        }
      },
      list: async () => ({ items: [], nextCursor: null, exhausted: true }),
      fetch: async () => ({ bytes: Buffer.from(""), mime: "text/plain" }),
      listTables: () => [{ name: "orders", primaryKey: "id", columns: ["id", "name"] }],
      readRows: async (_config, table, offset, limit) => {
        readArgs.push({ table, offset, limit });
        return { columns: ["id", "name"], rows: [["1", "a"]] };
      },
    };
    const config: ServerConfig = {
      service: "source-db-api-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    const service = {
      get: async (_orgId: number, publicId: string) => {
        if (publicId === "nope") {
          throw new AppError("source_not_found", 404, "source_not_found");
        }
        if (publicId === "src2") {
          return { ...source, publicId: "src2", sourceType: "web" as const };
        }
        return source;
      },
    } as unknown as SourceService;
    registerDbBrowserRoutes(app, {
      service,
      connectors: new Map([["database", connector]]),
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
      },
      spaces: {
        resolve: async (_org, ids) => ids.map(() => 2),
        publicIds: async () => new Map([[2, "space1"]]),
      },
      authorizer: {
        async require(input) {
          authorized.push(`${input.action}:${input.resourceType}:${input.resourceId}`);
        },
      },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it("lists the configured tables with the primary key", async () => {
    const response = await app.inject({ method: "GET", url: "/v3/sources/src1/db/tables" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ name: "orders", primary_key: "id", columns: ["id", "name"] }],
    });
    expect(authorized).toContain("read:source:7");
  });

  it("pages rows with a 200 cap", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/v3/sources/src1/db/tables/orders/rows?offset=1&limit=20",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      columns: ["id", "name"],
      rows: [["1", "a"]],
      offset: 1,
      limit: 20,
    });
    expect(readArgs.at(-1)).toEqual({ table: "orders", offset: 1, limit: 20 });

    const tooBig = await app.inject({
      method: "GET",
      url: "/v3/sources/src1/db/tables/orders/rows?limit=201",
    });
    expect(tooBig.statusCode).toBe(400);

    const negative = await app.inject({
      method: "GET",
      url: "/v3/sources/src1/db/tables/orders/rows?offset=-1",
    });
    expect(negative.statusCode).toBe(400);
  });

  it("refuses sources that are not databases", async () => {
    const response = await app.inject({ method: "GET", url: "/v3/sources/src2/db/tables" });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "source_not_database" });
  });

  it("returns 404 for an unknown source", async () => {
    const response = await app.inject({ method: "GET", url: "/v3/sources/nope/db/tables" });
    expect(response.statusCode).toBe(404);
  });

  it("validates an unsaved database config with a one-row read", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/sources/db/test",
      payload: {
        space_id: "space1",
        config: { dsn_ref: "SOURCE_TEST", schema: "public" },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ connection_status: "valid", failure_reason: "" });
    expect(readArgs.at(-1)).toEqual({ table: "orders", offset: 0, limit: 1 });
    expect(authorized).toContain("write:space:2");
  });

  it("reports an invalid config without failing the request", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/sources/db/test",
      payload: { space_id: "space1", config: { bad: true } },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      connection_status: "invalid",
      failure_reason: "bad_config",
    });
  });
});
