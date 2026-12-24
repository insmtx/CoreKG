import {
  buildDocumentIr,
  type DocumentIr,
  type IrBlockInput,
  type IrLocation,
} from "../domain/document-ir.js";
import type { ParsedSheet } from "../domain/excel.js";

/** Rows per reading passage; every passage repeats the header row in its table. */
export const EXCEL_ROWS_PER_PASSAGE = 10;

/**
 * Builds the same IR shape as document parsers so Excel follows the standard
 * passage/chunk pipeline: one sheet becomes a heading path, row groups become
 * table blocks with source row numbers and repeated headers.
 */
export function buildExcelIr(input: {
  documentVersionId: number;
  fileName: string;
  sheets: readonly ParsedSheet[];
}): DocumentIr {
  const blocks: IrBlockInput[] = [];
  for (const sheet of input.sheets) {
    const page = sheet.index + 1;
    const sheetName = sheet.name.trim() === "" ? `Sheet ${page}` : sheet.name.trim();
    blocks.push({
      type: "heading",
      text: sheetName,
      level: 1,
      location: location(page),
    });
    if (sheet.rows.length === 0) {
      continue;
    }
    const columns =
      sheet.columns.length === 0
        ? [{ sourceName: "", name: "c1", type: "text" as const }]
        : sheet.columns;
    const header = [
      "行",
      ...columns.map((column, index) => {
        const source = column.sourceName.trim();
        return source === "" ? column.name || `列${index + 1}` : source;
      }),
    ];
    for (let start = 0; start < sheet.rows.length; start += EXCEL_ROWS_PER_PASSAGE) {
      const rows = sheet.rows.slice(start, start + EXCEL_ROWS_PER_PASSAGE);
      const startRow = sheet.headerRow + 1 + start;
      const endRow = startRow + rows.length - 1;
      blocks.push({
        type: "heading",
        text: startRow === endRow ? `行 ${startRow}` : `行 ${startRow}–${endRow}`,
        level: 2,
        location: location(page),
      });
      const cells: string[][] = [header];
      for (const [index, row] of rows.entries()) {
        cells.push([
          String(startRow + index),
          ...columns.map((_, columnIndex) => row[columnIndex] ?? ""),
        ]);
      }
      blocks.push({
        type: "table",
        text: "",
        location: location(page),
        table: { header_rows: 1, cells },
      });
    }
  }
  if (blocks.length === 0) {
    blocks.push({
      type: "heading",
      text: input.fileName,
      level: 1,
      location: location(1),
    });
  }
  const pageCount = input.sheets.reduce((max, sheet) => Math.max(max, sheet.index + 1), 1);
  return buildDocumentIr({
    documentVersionId: input.documentVersionId,
    title: input.fileName,
    parser: "excel",
    parserVersion: "1.1.0",
    pageCount,
    blocks,
  });
}

function location(page: number): IrLocation {
  return { page, bbox: [0, 0, 0, 0] };
}
