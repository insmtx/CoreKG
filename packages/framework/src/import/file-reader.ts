import ExcelJS from "exceljs";
import { Readable } from "node:stream";
import { AppError } from "../errors/app-error.js";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_TEXT_CHARS } from "./limits.js";

export interface ReadImportTextOptions {
  errorPrefix?: string;
  maxFileBytes?: number;
  maxTextChars?: number;
}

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

async function workbookText(
  fileName: string,
  body: Buffer,
  failUnreadable: () => never,
): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  try {
    if (fileName.endsWith(".csv")) {
      await workbook.csv.read(Readable.from(body));
    } else {
      await workbook.xlsx.load(body as unknown as ExcelJS.Buffer);
    }
  } catch {
    failUnreadable();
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

export async function readImportText(
  fileName: string,
  body: Buffer,
  options: ReadImportTextOptions = {},
): Promise<string> {
  const prefix = options.errorPrefix ?? "import";
  const maxFileBytes = options.maxFileBytes ?? IMPORT_MAX_FILE_BYTES;
  const maxTextChars = options.maxTextChars ?? IMPORT_MAX_TEXT_CHARS;
  const fail = (suffix: string): never => {
    throw new AppError("invalid_argument", 400, `${prefix}_${suffix}`);
  };
  const lower = fileName.toLowerCase();
  const extension = lower.endsWith(".txt")
    ? "txt"
    : lower.endsWith(".csv")
      ? "csv"
      : lower.endsWith(".xlsx")
        ? "xlsx"
        : undefined;
  if (extension === undefined) {
    fail("file_unsupported");
  }
  if (body.length === 0) {
    fail("file_empty");
  }
  if (body.length > maxFileBytes) {
    fail("file_too_large");
  }
  const text =
    extension === "txt"
      ? body.toString("utf8")
      : await workbookText(lower, body, () => fail("file_unreadable"));
  if (text.trim() === "") {
    fail("file_empty");
  }
  if ([...text].length > maxTextChars) {
    fail("text_too_long");
  }
  return text;
}
