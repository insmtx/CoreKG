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
    try {
      return await this.askWithModel(input);
    } catch (error) {
      if (error instanceof AppError && error.code === "model_not_configured") {
        return this.keywordSearch(input);
      }
      throw error;
    }
  }

  private async askWithModel(input: ExcelAskInput): Promise<ExcelAskResult> {
    const question = input.question.trim();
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

  /**
   * Deterministic fallback when no chat/QA model profile is configured. It keeps
   * table search usable by matching keywords inside the selected sheet tables
   * and echoing matching rows with their source row numbers.
   */
  private async keywordSearch(input: ExcelAskInput): Promise<ExcelAskResult> {
    const question = input.question.trim();
    const allowedTables = input.sheets.map((sheet) => sheet.dataTable);
    const terms = fallbackTerms(question);
    const sheets = input.sheets.map((sheet) => ({ id: sheet.publicId, name: sheet.sheetName }));
    if (input.sheets.length === 1) {
      const sheet = input.sheets[0]!;
      const columns = sheet.columns.length === 0
        ? [{ sourceName: "", name: "c1", type: "text" as const }]
        : sheet.columns;
      const aliases = uniqueAliases(columns.map((column, index) =>
        column.sourceName.trim() === "" ? (column.name || `列${index + 1}`) : column.sourceName.trim(),
      ));
      const matchesSheet = sheetNameMatches(sheet.sheetName, question);
      const where = matchesSheet || terms.length === 0
        ? ""
        : whereClause(columns.map((column) => column.name), terms);
      const sql =
        `select (row_no + ${sheet.headerRow}) as "行号", ${columns
          .map((column, index) => `${quoteIdent(column.name)} as ${quoteIdent(aliases[index]!)}`)
          .join(", ")} from ${sheet.dataTable}${where} order by row_no asc limit 100`;
      const result = await this.deps.tables.runSelect(sql, allowedTables);
      const answer =
        result.rows.length === 0
          ? "未配置问答模型，按关键字未在所选表格中找到匹配行。"
          : matchesSheet || terms.length === 0
            ? `未配置问答模型，已返回所选表格前 ${result.rows.length} 行。`
            : `未配置问答模型，已按关键字在所选表格中检索到 ${result.rows.length} 行。`;
      return { answer, sql, columns: result.columns, rows: result.rows, sheets };
    }
    const maxColumns = Math.max(...input.sheets.map((sheet) => sheet.columns.length), 1);
    const columns = ["工作表", "行号", ...Array.from({ length: maxColumns }, (_, index) => `列${index + 1}`)];
    const rows: string[][] = [];
    const statements: string[] = [];
    for (const sheet of input.sheets) {
      const sheetColumns = sheet.columns.length === 0
        ? [{ sourceName: "", name: "c1", type: "text" as const }]
        : sheet.columns;
      const matchesSheet = sheetNameMatches(sheet.sheetName, question);
      const where = matchesSheet || terms.length === 0
        ? ""
        : whereClause(sheetColumns.map((column) => column.name), terms);
      const selectColumns = Array.from({ length: maxColumns }, (_, index) => {
        const column = sheetColumns[index];
        return column === undefined
          ? `null::text as "列${index + 1}"`
          : `${quoteIdent(column.name)} as "列${index + 1}"`;
      });
      const sql =
        `select (row_no + ${sheet.headerRow}) as "行号", ${selectColumns.join(", ")} from ${sheet.dataTable}${where} order by row_no asc limit 100`;
      statements.push(sql);
      const result = await this.deps.tables.runSelect(sql, allowedTables);
      for (const row of result.rows) {
        rows.push([sheet.sheetName, ...row]);
        if (rows.length >= 200) {
          break;
        }
      }
      if (rows.length >= 200) {
        break;
      }
    }
    const answer =
      rows.length === 0
        ? "未配置问答模型，按关键字未在所选表格中找到匹配行。"
        : `未配置问答模型，已按关键字在所选表格中检索到 ${rows.length} 行。`;
    return { answer, sql: statements.join(";\n"), columns, rows, sheets };
  }
}

function quoteIdent(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function uniqueAliases(names: string[]): string[] {
  const used = new Set<string>(["行号"]);
  return names.map((name, index) => {
    let candidate = name.trim() === "" ? `列${index + 1}` : name.trim();
    if (used.has(candidate)) {
      candidate = `${candidate}_${index + 1}`;
    }
    used.add(candidate);
    return candidate;
  });
}

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function fallbackTerms(question: string): string[] {
  const stop = new Set([
    "请问", "一下", "哪些", "什么", "多少", "怎么", "如何", "是否", "有没有",
    "列出", "查询", "检索", "表格", "其中", "里面", "的", "是", "有", "和", "与",
    "及", "吗", "呢", "了", "中", "请", "帮",
  ]);
  const cleaned = question
    .replace(/[，。？！、,.?!:：;；()（）[\]【】"“”']/g, " ")
    .trim();
  const terms = new Set<string>();
  for (const raw of cleaned.split(/\s+/)) {
    const term = raw.trim();
    if (term === "" || stop.has(term)) {
      continue;
    }
    terms.add(term);
    const cjk = term.replace(/[^\u4e00-\u9fff]/g, "");
    if (cjk.length >= 4 && cjk.length === term.length) {
      for (let index = 0; index + 2 <= term.length; index += 1) {
        terms.add(term.slice(index, index + 2));
      }
    }
    if (terms.size >= 24) {
      break;
    }
  }
  if (terms.size === 0) {
    const fallback = cleaned.trim();
    if (fallback !== "") {
      terms.add(fallback);
    }
  }
  return [...terms].slice(0, 24);
}

function sheetNameMatches(sheetName: string, question: string): boolean {
  const name = sheetName.replace(/\s+/g, "").toLowerCase();
  const q = question.replace(/\s+/g, "").toLowerCase();
  return name !== "" && q !== "" && (q.includes(name) || name.includes(q));
}

function whereClause(columnNames: string[], terms: string[]): string {
  const haystack = columnNames
    .map((name) => `coalesce(${quoteIdent(name)}, '')`)
    .join(" || ' ' || ");
  const predicates = terms.map(
    (term) => `(${haystack}) ilike ${sqlString(`%${escapeLike(term)}%`)} escape '\\'`,
  );
  return ` where (${predicates.join(" or ")})`;
}
