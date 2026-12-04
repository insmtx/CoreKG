import ExcelJS from "exceljs";
import {
  ExcelParseError,
  assertExcelLimits,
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
  workbook.worksheets.forEach((worksheet, index) => {
    const matrix: string[][] = [];
    for (let rowNumber = 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber);
      const cells: string[] = [];
      for (let column = 1; column <= worksheet.columnCount; column += 1) {
        cells.push(cellText(row.getCell(column).value));
      }
      matrix.push(cells);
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
