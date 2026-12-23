import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import {
  EMPTY_RESULT_ANSWER,
  ExcelQaService,
  createModelChatPort,
  extractSelect,
  type ChatMessage,
  type ExcelQueryPort,
  type ExcelSheetRef,
} from "../src/index.js";

const sheet: ExcelSheetRef = {
  id: 1,
  publicId: "sheet1",
  orgId: 1,
  namespaceId: 2,
  documentId: 3,
  documentVersionId: 4,
  sheetIndex: 0,
  sheetName: "People",
  headerRow: 1,
  totalRows: 2,
  totalColumns: 2,
  columns: [
    { sourceName: "name", name: "c1", type: "text" },
    { sourceName: "age", name: "c2", type: "text" },
  ],
  dataTable: "excel_data_1",
  status: "active",
};

function fakeTables(
  result: { columns: string[]; rows: string[][] },
  seen: { sql?: string; allowed?: string[] } = {},
): ExcelQueryPort {
  return {
    findSheets: async () => [sheet],
    sheetDdl: () => [
      "create table excel_data_1 (row_no bigint primary key, c1 text, c2 text);",
    ],
    async runSelect(sql, allowedTables) {
      seen.sql = sql;
      seen.allowed = allowedTables;
      return result;
    },
  };
}

function fakeChat(replies: string[]): {
  port: { chat(input: { orgId: number; messages: ChatMessage[] }): Promise<string> };
  calls: Array<{ orgId: number; messages: ChatMessage[] }>;
} {
  const calls: Array<{ orgId: number; messages: ChatMessage[] }> = [];
  return {
    calls,
    port: {
      async chat(input) {
        calls.push(input);
        return replies.shift() ?? "";
      },
    },
  };
}

describe("excel qa service", () => {
  it("asks for sql, runs it and summarizes the rows", async () => {
    const seen: { sql?: string; allowed?: string[] } = {};
    const chat = fakeChat([
      "```sql\nselect c1, c2 from excel_data_1 order by row_no\n```",
      "Alice 是年龄最大的。",
    ]);
    const service = new ExcelQaService({
      tables: fakeTables({ columns: ["c1", "c2"], rows: [["alice", "30"]] }, seen),
      chat: chat.port,
    });

    const result = await service.ask({ orgId: 7, sheets: [sheet], question: "谁年龄最大" });

    expect(result).toMatchObject({
      answer: "Alice 是年龄最大的。",
      sql: "select c1, c2 from excel_data_1 order by row_no",
      columns: ["c1", "c2"],
      rows: [["alice", "30"]],
      sheets: [{ id: "sheet1", name: "People" }],
    });
    expect(seen.allowed).toEqual(["excel_data_1"]);
    expect(chat.calls).toHaveLength(2);
    expect(chat.calls[0]!.messages[1]!.content).toContain("c1 = \"name\"");
  });

  it("answers directly when the query returns no rows", async () => {
    const chat = fakeChat(["select c1 from excel_data_1 where 1 = 0"]);
    const service = new ExcelQaService({
      tables: fakeTables({ columns: ["c1"], rows: [] }),
      chat: chat.port,
    });

    const result = await service.ask({ orgId: 7, sheets: [sheet], question: "有人吗" });

    expect(result.answer).toBe(EMPTY_RESULT_ANSWER);
    expect(result.rows).toEqual([]);
    expect(chat.calls).toHaveLength(1);
  });

  it("rejects a reply that is not a single select", async () => {
    const chat = fakeChat(["delete from excel_data_1"]);
    const service = new ExcelQaService({
      tables: fakeTables({ columns: [], rows: [] }),
      chat: chat.port,
    });
    await expect(
      service.ask({ orgId: 7, sheets: [sheet], question: "删掉" }),
    ).rejects.toMatchObject({ message: "model_did_not_return_select" });
  });

  it("falls back to keyword row search when the QA model is not configured", async () => {
    const seen: { sql?: string; allowed?: string[] } = {};
    const service = new ExcelQaService({
      tables: fakeTables({ columns: ["行号", "name", "age"], rows: [["1", "alice", "30"]] }, seen),
      chat: {
        async chat() {
          throw new AppError("model_not_configured", 503, "model_not_configured");
        },
      },
    });
    const result = await service.ask({ orgId: 7, sheets: [sheet], question: "Alice" });
    expect(result.answer).toContain("未配置问答模型");
    expect(result.rows).toEqual([["1", "alice", "30"]]);
    expect(result.columns).toEqual(["行号", "name", "age"]);
    expect(result.sql).toContain("from excel_data_1");
    expect(result.sql).toContain("row_no + 1");
    expect(result.sql).toContain("ilike");
    expect(seen.allowed).toEqual(["excel_data_1"]);
  });

  it("requires a question and at least one sheet", async () => {
    const service = new ExcelQaService({
      tables: fakeTables({ columns: [], rows: [] }),
      chat: fakeChat([]).port,
    });
    await expect(
      service.ask({ orgId: 7, sheets: [sheet], question: "  " }),
    ).rejects.toBeInstanceOf(AppError);
    await expect(
      service.ask({ orgId: 7, sheets: [], question: "q" }),
    ).rejects.toMatchObject({ message: "sheet_ids_required" });
  });
});

describe("extractSelect", () => {
  it("unwraps fences and keeps one statement", () => {
    expect(extractSelect("```sql\nselect 1\n```")).toBe("select 1");
    expect(extractSelect("with t as (select 1) select * from t;")).toBe(
      "with t as (select 1) select * from t",
    );
  });

  it("rejects writes, multiple statements and chatter", () => {
    expect(extractSelect("update t set c1 = 'x'")).toBeUndefined();
    expect(extractSelect("select 1; select 2")).toBeUndefined();
    expect(extractSelect("ok: select 1")).toBeUndefined();
  });
});

describe("model chat port", () => {
  it("maps the qa scene result to text", async () => {
    const seen: unknown[] = [];
    const port = createModelChatPort({
      async chat(input) {
        seen.push(input);
        return { content: "answer" };
      },
    });
    await expect(
      port.chat({ orgId: 4, messages: [{ role: "user", content: "hi" }] }),
    ).resolves.toBe("answer");
    expect(seen[0]).toMatchObject({ orgId: 4, scene: "qa" });
  });
});
