import { AppError } from "@corekg/framework";
import { extractSelect } from "../domain/sql.js";
import type { ExcelQaDeps, ExcelSheetRef } from "./ports.js";

export const EMPTY_RESULT_ANSWER = "没有找到结果";

export interface ExcelAskInput {
  orgId: number;
  sheets: ExcelSheetRef[];
  question: string;
}

export interface ExcelAskResult {
  answer: string;
  sql: string;
  columns: string[];
  rows: string[][];
  sheets: Array<{ id: string; name: string }>;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

const SYSTEM_PROMPT = [
  "你是表格问答助手。只输出一条 PostgreSQL SELECT 语句，不要解释，不要 Markdown 围栏。",
  "只能查询给出的表，列名使用 c1…cN 的物理列名；不要使用 INSERT/UPDATE/DELETE/DDL。",
  "需要多步计算时用 CTE，但整条语句仍必须是单个 SELECT/WITH。",
].join("\n");

export class ExcelQaService {
  constructor(private readonly deps: ExcelQaDeps) {}

  async ask(input: ExcelAskInput): Promise<ExcelAskResult> {
    const question = input.question.trim();
    if (question === "") {
      throw invalid("question_required");
    }
    if (input.sheets.length === 0) {
      throw invalid("sheet_ids_required");
    }

    const ddl = this.deps.tables.sheetDdl(input.sheets).join("\n");
    const mapping = input.sheets
      .map((sheet) => {
        const columns = sheet.columns
          .map((column) => `${column.name} = ${JSON.stringify(column.sourceName)}`)
          .join(", ");
        return `- ${sheet.dataTable} (${sheet.sheetName}, ${sheet.totalRows} 行): ${columns}`;
      })
      .join("\n");
    const generated = await this.deps.chat.chat({
      orgId: input.orgId,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `表结构:\n${ddl}\n\n列映射:\n${mapping}\n\n问题: ${question}`,
        },
      ],
    });
    const sql = extractSelect(generated);
    if (sql === undefined) {
      throw invalid("model_did_not_return_select");
    }

    const allowedTables = input.sheets.map((sheet) => sheet.dataTable);
    const result = await this.deps.tables.runSelect(sql, allowedTables);
    const sheets = input.sheets.map((sheet) => ({ id: sheet.publicId, name: sheet.sheetName }));

    if (result.rows.length === 0) {
      return { answer: EMPTY_RESULT_ANSWER, sql, columns: result.columns, rows: [], sheets };
    }

    const answer = await this.deps.chat.chat({
      orgId: input.orgId,
      messages: [
        { role: "system", content: "用中文简短回答问题，只依据给出的查询结果，不要编造。" },
        {
          role: "user",
          content: [
            `问题: ${question}`,
            `SQL: ${sql}`,
            `列: ${result.columns.join(", ")}`,
            `结果(最多 200 行): ${JSON.stringify(result.rows)}`,
          ].join("\n"),
        },
      ],
    });
    return { answer: answer.trim(), sql, columns: result.columns, rows: result.rows, sheets };
  }
}
