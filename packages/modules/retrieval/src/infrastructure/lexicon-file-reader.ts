import ExcelJS from "exceljs";
import { Readable } from "node:stream";
import { AppError } from "@corekg/framework";
import {
  LEXICON_IMPORT_MAX_FILE_BYTES,
  LEXICON_IMPORT_MAX_TEXT_CHARS,
} from "../application/lexicon-import-service.js";

const fail = (message: string): never => {
  throw new AppError("invalid_argument", 400, message);
};

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const cell = value as {
      richText?: Array<{ text?: string }>;
      text?: unknown;
      result?: unknown;
    };
    if (Array.isArray(cell.richText)) {
      return cell.richText.map((part) => part.text ?? "").join("");
    }
    if (cell.text !== undefined) {
      return cellText(cell.text as ExcelJS.CellValue);
    }
    if (cell.result !== undefined) {
      return cellText(cell.result as ExcelJS.CellValue);
    }
  }
  return String(value);
}

async function workbookText(fileName: string, body: Buffer): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  try {
    if (fileName.endsWith(".csv")) {
      await workbook.csv.read(Readable.from(body));
    } else {
      await workbook.xlsx.load(body as unknown as ExcelJS.Buffer);
    }
  } catch {
    fail("lexicon_import_file_unreadable");
  }
  const sheet = workbook.worksheets[0];
  if (sheet === undefined) {
    return "";
  }
  const lines: string[] = [];
  sheet.eachRow((row) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell) => {
      cells.push(cellText(cell.value).trim());
    });
    while (cells.length > 0 && cells[cells.length - 1] === "") {
      cells.pop();
    }
    if (cells.some((cell) => cell !== "")) {
      lines.push(cells.join("\t"));
    }
  });
  return lines.join("\n");
}

export async function readLexiconImportText(
  fileName: string,
  body: Buffer,
): Promise<string> {
  const lower = fileName.toLowerCase();
  const extension = lower.endsWith(".txt")
    ? "txt"
    : lower.endsWith(".csv")
      ? "csv"
      : lower.endsWith(".xlsx")
        ? "xlsx"
        : undefined;
  if (extension === undefined) {
    fail("lexicon_import_file_unsupported");
  }
  if (body.length === 0) {
    fail("lexicon_import_file_empty");
  }
  if (body.length > LEXICON_IMPORT_MAX_FILE_BYTES) {
    fail("lexicon_import_file_too_large");
  }
  const text =
    extension === "txt" ? body.toString("utf8") : await workbookText(lower, body);
  if (text.trim() === "") {
    fail("lexicon_import_file_empty");
  }
  if ([...text].length > LEXICON_IMPORT_MAX_TEXT_CHARS) {
    fail("lexicon_import_text_too_long");
  }
  return text;
}
