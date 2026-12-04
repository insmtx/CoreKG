import { parse } from "csv-parse/sync";
import { basename } from "node:path";
import {
  ExcelParseError,
  assertExcelLimits,
  sheetFromMatrix,
  type ParsedSheet,
} from "../domain/excel.js";

export function parseCsv(bytes: Buffer, fileName: string): ParsedSheet[] {
  let matrix: string[][];
  try {
    matrix = parse(bytes, {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
    }) as string[][];
  } catch {
    throw new ExcelParseError("invalid_csv");
  }
  const sheet = sheetFromMatrix({ index: 0, name: sheetNameOf(fileName), matrix });
  if (sheet === undefined) {
    throw new ExcelParseError("empty_workbook");
  }
  assertExcelLimits([sheet]);
  return [sheet];
}

function sheetNameOf(fileName: string): string {
  const name = basename(fileName.replaceAll("\\", "/"));
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return stem.trim() === "" ? "Sheet1" : stem.slice(0, 128);
}
