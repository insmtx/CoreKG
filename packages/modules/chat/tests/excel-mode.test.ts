import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { registerChatRoutes } from "../src/interfaces/chat.routes.js";
import { fakeExcel, sheetOf } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";
import { serviceWith } from "./support/chat-fixture.js";

describe("excel chat mode", () => {
  it("delegates to ExcelQaService and cites the sheet", async () => {
    const model = new FakeChatModel();
    const context = {
      async resolve(): Promise<never> {
        throw new Error("excel mode must not retrieve");
      },
    };
    const { service } = serviceWith(model, context);
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "excel",
    });
    const sheets = await fakeExcel.tables.findSheets(1, ["Sh1"]);
    const result = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "总共有几行？",
      sheets,
    });

    expect(result.answer.content).toBe("excel answer");
    expect(result.answer.references).toEqual([
      { kind: "external", refPublicId: "Sh1", type: "excel_sheet", page: null, blockId: "" },
    ]);
    expect(result.excel).toMatchObject({ sql: "select 1", columns: ["c1"], rows: [["1"]] });
    expect(model.chatCalls).toHaveLength(0);
  });

  it("rejects excel mode without sheets", async () => {
    const { service } = serviceWith(new FakeChatModel());
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "excel",
    });
    await expect(
      service.ask({ orgId: 1, userId: 2, sessionId: session.id, question: "hi" }),
    ).rejects.toThrow("sheet_ids_required");
  });
});

describe("excel chat route", () => {
  it("404s a sheet outside the session spaces", async () => {
    const { service, repository } = serviceWith(new FakeChatModel());
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "excel",
    });
    const app = createServer({
      service: "chat-excel-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerChatRoutes(app, {
      service,
      repository,
      authenticator: {
        async authenticate() {},
        principalOf: () => ({ kind: "user", userId: 2, orgId: 1 }),
      },
      spaces: {
        resolve: async (_orgId, ids) => ids.map(() => 10),
        publicIds: async () => new Map([[10, "Ss1"]]),
      },
      authorizer: { require: async () => undefined },
      tables: {
        ...fakeExcel.tables,
        findSheets: async (_orgId, publicIds) =>
          publicIds.map((publicId) => sheetOf(publicId, publicId === "Elsewhere" ? 99 : 10)),
      },
    });

    const response = await app.inject({
      method: "POST",
      url: `/v3/chat/sessions/${session.publicId}/messages`,
      payload: { question: "hi", mode: "excel", sheet_public_ids: ["Elsewhere"] },
    });
    expect(response.statusCode).toBe(404);

    const unknown = await app.inject({
      method: "POST",
      url: `/v3/chat/sessions/${session.publicId}/messages`,
      payload: { question: "hi", mode: "excel" },
    });
    expect(unknown.statusCode).toBe(400);
    expect((unknown.json() as { code: string }).code).toBe("invalid_argument");
    await app.close();
  });
});
