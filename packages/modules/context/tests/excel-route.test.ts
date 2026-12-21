import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createServer,
  type AppServer,
  type ServerConfig,
} from "@corekg/framework";
import {
  ExcelQaService,
  type ChatMessage,
  type ContextPrincipal,
  type ExcelQueryPort,
  type ExcelSheetRef,
} from "../src/index.js";
import { createContextModule } from "../src/module.js";

const principal: ContextPrincipal = { kind: "user", userId: 1, orgId: 10 };
const namespacePublicId = "space1";

const sheet: ExcelSheetRef = {
  id: 1,
  publicId: "sheet1",
  orgId: 10,
  namespaceId: 20,
  documentId: 3,
  documentVersionId: 4,
  sheetIndex: 0,
  sheetName: "People",
  headerRow: 1,
  totalRows: 1,
  totalColumns: 1,
  columns: [{ sourceName: "name", name: "c1", type: "text" }],
  dataTable: "excel_data_1",
  status: "active",
};

const tables: ExcelQueryPort = {
  findSheets: async () => [sheet],
  sheetDdl: () => ["create table excel_data_1 (row_no bigint primary key, c1 text);"],
  runSelect: async () => ({ columns: ["c1"], rows: [["alice"]] }),
};

describe("excel ask route", () => {
  let app: AppServer;
  let denied: string[];

  beforeAll(() => {
    denied = [];
    const config: ServerConfig = {
      service: "context-api-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    const module = createContextModule({
      gateway: {
        chat: async (input: { orgId: number; messages: ChatMessage[] }) =>
          input.messages.some((message) => message.content.includes("结果(最多"))
            ? "alice"
            : "select c1 from excel_data_1",
      },
      tables,
      authenticator: {
        authenticate: async (request) => {
          if (request.headers.authorization !== "Bearer user") {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: () => principal,
      },
      spaces: {
        resolve: async (_org, ids) => ids.map(() => 20),
        publicIds: async () => new Map([[20, namespacePublicId]]),
      },
      authorizer: {
        async require(input) {
          if (input.resourceType === "document") {
            denied.push(String(input.resourceId));
            throw new AppError("permission_denied", 403, "permission_denied");
          }
        },
      },
    });
    module.register?.(app, { config, logger: app.log, db: {} as never });
  });

  afterAll(async () => {
    await app.close();
  });

  const ask = (payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/v3/excel/ask",
      headers: { authorization: "Bearer user" },
      payload: { namespace_id: namespacePublicId, sheet_ids: ["sheet1"], question: "谁", ...payload },
    });

  it("requires authentication", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/excel/ask",
      payload: { namespace_id: namespacePublicId, sheet_ids: ["sheet1"], question: "谁" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("requires a question and sheet ids", async () => {
    expect((await ask({ question: "" })).statusCode).toBe(400);
    expect((await ask({ sheet_ids: [] })).statusCode).toBe(400);
  });

  it("checks the document permission for every sheet", async () => {
    const response = await ask({});
    expect(response.statusCode).toBe(403);
    expect(denied).toEqual(["3"]);
  });

  it("accepts namespace_id and rejects sheets outside the namespace", async () => {
    const outer = sheet;
    const tablesOutside: ExcelQueryPort = {
      ...tables,
      findSheets: async () => [{ ...outer, namespaceId: 21 }],
    };
    const server = createServer({
      service: "context-api-test-outside",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    createContextModule({
      gateway: { chat: async () => "" },
      tables: tablesOutside,
      authenticator: { authenticate: async () => {}, principalOf: () => principal },
      spaces: {
        resolve: async (_org, ids) => ids.map(() => 20),
        publicIds: async () => new Map([[20, namespacePublicId]]),
      },
      authorizer: { require: async () => {} },
    }).register?.(server, {
      config: {
        service: "context-api-test-outside",
        host: "127.0.0.1",
        port: 0,
        env: "test",
        logLevel: "silent",
      },
      logger: server.log,
      db: {} as never,
    });
    const response = await server.inject({
      method: "POST",
      url: "/v3/excel/ask",
      payload: { namespace_id: namespacePublicId, sheet_ids: ["sheet1"], question: "谁" },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ message: "sheet_outside_namespace" });
    await server.close();
  });

  it("answers and returns the generated select when allowed", async () => {
    const allowed = createServer({
      service: "context-api-test-ok",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    createContextModule({
      gateway: {
        chat: async (input: { orgId: number; messages: ChatMessage[] }) =>
          input.messages.some((message) => message.content.includes("结果(最多"))
            ? "alice"
            : "select c1 from excel_data_1",
      },
      tables,
      authenticator: {
        authenticate: async () => {},
        principalOf: () => principal,
      },
      spaces: {
        resolve: async (_org, ids) => ids.map(() => 20),
        publicIds: async () => new Map([[20, namespacePublicId]]),
      },
      authorizer: { require: async () => {} },
    }).register?.(allowed, {
      config: {
        service: "context-api-test-ok",
        host: "127.0.0.1",
        port: 0,
        env: "test",
        logLevel: "silent",
      },
      logger: allowed.log,
      db: {} as never,
    });
    const response = await allowed.inject({
      method: "POST",
      url: "/v3/excel/ask",
      payload: { namespace_id: namespacePublicId, sheet_ids: ["sheet1"], question: "谁" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      answer: "alice",
      sql: "select c1 from excel_data_1",
      rows: [["alice"]],
      sheets: [{ id: "sheet1", name: "People" }],
    });
    await allowed.close();
  });

  it("rejects excel ask with 409 plugin_disabled when document.excel is disabled", async () => {
    const disabled = createServer({
      service: "context-api-test-disabled",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    createContextModule({
      gateway: { chat: async () => "alice" },
      tables,
      authenticator: { authenticate: async () => {}, principalOf: () => principal },
      spaces: {
        resolve: async (_org, ids) => ids.map(() => 20),
        publicIds: async () => new Map([[20, namespacePublicId]]),
      },
      authorizer: { require: async () => {} },
      gate: {
        isEnabled: async () => false,
        isAnyEnabled: async () => false,
        requireEnabled: async (_namespaceId, key) => {
          throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
        },
      },
    }).register?.(disabled, {
      config: {
        service: "context-api-test-disabled",
        host: "127.0.0.1",
        port: 0,
        env: "test",
        logLevel: "silent",
      },
      logger: disabled.log,
      db: {} as never,
    });
    const response = await disabled.inject({
      method: "POST",
      url: "/v3/excel/ask",
      payload: { namespace_id: namespacePublicId, sheet_ids: ["sheet1"], question: "谁" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ message: "plugin_disabled:document.excel" });
    await disabled.close();
  });

  it("builds a real service with the fake tables", () => {
    expect(new ExcelQaService({ tables, chat: { chat: async () => "" } })).toBeInstanceOf(
      ExcelQaService,
    );
  });
});
