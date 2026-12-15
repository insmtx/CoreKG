export const EXCEL_DATA_TABLE_PREFIX = "excel_data_";
export const MAX_EXCEL_SHEETS = 50;
export const MAX_EXCEL_CELLS = 1_000_000;
export const MAX_EXCEL_ROWS_PER_PAGE = 200;

export type ExcelColumn = {
  /** Header text as written in the sheet (may be empty). */
  sourceName: string;
  /** Safe physical column name: c1, c2, ... */
  name: string;
  type: string;
};

export interface ExcelSheet {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  documentId: number;
  documentVersionId: number;
  sheetIndex: number;
  sheetName: string;
  headerRow: number;
  totalRows: number;
  totalColumns: number;
  columns: ExcelColumn[];
  dataTable: string;
  status: "active" | "invalid";
}

export interface ExcelSheetInput {
  index: number;
  name: string;
  headerRow: number;
  columns: ExcelColumn[];
  rows: Array<Array<string | null>>;
}

/** Physical column name for a zero-based sheet column. */
export function excelColumnName(index: number): string {
  return `c${index + 1}`;
}

export function excelDataTableName(sheetId: number): string {
  if (!Number.isInteger(sheetId) || sheetId <= 0) {
    throw new Error("invalid_excel_sheet_id");
  }
  return `${EXCEL_DATA_TABLE_PREFIX}${sheetId}`;
}

export function isExcelDataTableName(value: string): boolean {
  return /^excel_data_[1-9][0-9]*$/.test(value);
}

/** Enforces the per-document limits; the whole import fails rather than truncating. */
export function excelLimitError(sheets: number, cells: number): string | undefined {
  if (sheets > MAX_EXCEL_SHEETS) {
    return "too_many_sheets";
  }
  if (cells > MAX_EXCEL_CELLS) {
    return "too_many_cells";
  }
  return undefined;
}

export function buildExcelColumns(sourceNames: readonly string[]): ExcelColumn[] {
  return sourceNames.map((sourceName, index) => ({
    sourceName,
    name: excelColumnName(index),
    type: "text",
  }));
}

/**
 * A generated single-statement SELECT guard. This is not a full SQL parser: it
 * rejects obvious writes and only allows the listed data tables, which is
 * enough because the query runs in a read-only transaction as well.
 */
export function readOnlySelectError(
  sql: string,
  allowedTables: readonly string[],
): string | undefined {
  const text = stripTrailingSemicolon(sql).trim();
  if (text === "") {
    return "sql_required";
  }
  if (text.includes(";")) {
    return "single_statement_only";
  }
  if (text.includes("--") || text.includes("/*")) {
    return "comments_not_allowed";
  }
  if (!/^(select|with)\b/i.test(text)) {
    return "select_only";
  }
  const withoutStrings = text.replaceAll(/'([^']|'')*'/g, "''");
  if (
    /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|call|do|vacuum|analyze|merge|set|begin|commit|rollback)\b/i.test(
      withoutStrings,
    )
  ) {
    return "write_statement_not_allowed";
  }
  const allowed = new Set(allowedTables.map((table) => table.toLowerCase()));
  const ctes = cteNamesOf(withoutStrings);
  for (const table of tableRefsOf(withoutStrings)) {
    if (!allowed.has(table) && !ctes.has(table)) {
      return "table_not_allowed";
    }
  }
  return undefined;
}

function stripTrailingSemicolon(sql: string): string {
  return sql.replace(/;+\s*$/, "");
}

function tableRefsOf(sql: string): string[] {
  const tables = new Set<string>();
  for (const match of sql.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_."]*)/gi)) {
    const raw = match[1];
    if (raw === undefined) {
      continue;
    }
    const last = raw.replaceAll('"', "").split(".").at(-1);
    if (last !== undefined && last !== "") {
      tables.add(last.toLowerCase());
    }
  }
  return [...tables];
}

function cteNamesOf(sql: string): Set<string> {
  const names = new Set<string>();
  for (const match of sql.matchAll(/\b(?:with|,)\s*([a-z_][a-z0-9_]*)\s+as\s*\(/gi)) {
    if (match[1] !== undefined) {
      names.add(match[1].toLowerCase());
    }
  }
  return names;
}
