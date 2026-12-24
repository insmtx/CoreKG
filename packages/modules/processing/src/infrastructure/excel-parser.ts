import ExcelJS from "exceljs";
import {
  ExcelParseError,
  assertExcelLimits,
  excelSheetLimitError,
  sheetFromMatrix,
  type ParsedSheet,
} from "../domain/excel.js";
import { parseCsv } from "./csv-parser.js";

/** Converts one ExcelJS cell value to text; dates use ISO, rich text is joined. */
function cellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "object") {
    const cell = value as {
      richText?: Array<{ text?: string }>;
      text?: unknown;
      result?: unknown;
      error?: unknown;
    };
    if (Array.isArray(cell.richText)) {
      return cell.richText.map((part) => part.text ?? "").join("");
    }
    if (cell.text !== undefined && cell.text !== null) {
      return cellText(cell.text);
    }
    if (cell.result !== undefined && cell.result !== null) {
      return cellText(cell.result);
    }
    return "";
  }
  return String(value);
}

export async function parseXlsx(bytes: Buffer): Promise<ParsedSheet[]> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  } catch {
    throw new ExcelParseError("invalid_xlsx");
  }
  const sheets: ParsedSheet[] = [];
  let estimatedCells = 0;
  workbook.worksheets.forEach((worksheet, index) => {
    // Legacy .xls/.xlsx exports often carry formatting across hundreds of
    // columns and thousands of empty rows. Walk only populated cells instead of
    // iterating rowCount * columnCount, which can hang the worker on dictionaries.
    const rows = new Map<number, string[]>();
    let maxRow = 0;
    let maxColumn = 0;
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
        const text = cellText(cell.value);
        if (text === "") return;
        if (columnNumber > maxColumn) maxColumn = columnNumber;
        cells[columnNumber - 1] = text;
      });
      if (cells.length === 0) return;
      if (rowNumber > maxRow) maxRow = rowNumber;
      rows.set(rowNumber, cells);
    });
    if (rows.size === 0) return;
    const sheetCells = maxRow * maxColumn;
    estimatedCells += sheetCells;
    const limitError = excelSheetLimitError(sheets.length + 1, estimatedCells);
    if (limitError !== undefined) {
      throw new ExcelParseError(limitError);
    }
    const matrix: string[][] = [];
    for (let rowNumber = 1; rowNumber <= maxRow; rowNumber += 1) {
      matrix.push(rows.get(rowNumber) ?? []);
    }
    const sheet = sheetFromMatrix({ index, name: worksheet.name, matrix });
    if (sheet !== undefined) {
      sheets.push(sheet);
    }
  });
  if (sheets.length === 0) {
    throw new ExcelParseError("empty_workbook");
  }
  assertExcelLimits(sheets);
  return sheets;
}

function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf(".");
  return index <= 0 ? "" : fileName.slice(index + 1).toLowerCase();
}

export async function parseWorkbook(input: {
  bytes: Buffer;
  mimeType: string;
  fileName: string;
}): Promise<ParsedSheet[]> {
  const mime = input.mimeType.split(";")[0]!.trim().toLowerCase();
  const extension = extensionOf(input.fileName);
  if (mime === "text/csv" || extension === "csv") {
    return parseCsv(input.bytes, input.fileName);
  }
  if (
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    extension === "xlsx"
  ) {
    return parseXlsx(input.bytes);
  }
  throw new ExcelParseError(`unsupported_excel_type:${input.mimeType || extension || "unknown"}`);
}
