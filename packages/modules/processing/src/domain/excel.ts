export const EXCEL_MAX_SHEETS = 50;
export const EXCEL_MAX_CELLS = 1_000_000;

export type ParsedColumn = {
  sourceName: string;
  name: string;
  type: "text";
};

/** One parsed sheet; structurally compatible with the document module's input. */
export interface ParsedSheet {
  index: number;
  name: string;
  headerRow: number;
  columns: ParsedColumn[];
  rows: Array<Array<string | null>>;
}

export function buildParsedColumns(sourceNames: readonly string[]): ParsedColumn[] {
  return sourceNames.map((sourceName, index) => ({
    sourceName,
    name: `c${index + 1}`,
    type: "text",
  }));
}

export function excelSheetLimitError(sheetCount: number, cellCount: number): string | undefined {
  if (sheetCount > EXCEL_MAX_SHEETS) {
    return `too_many_sheets:${sheetCount}>${EXCEL_MAX_SHEETS}`;
  }
  if (cellCount > EXCEL_MAX_CELLS) {
    return `too_many_cells:${cellCount}>${EXCEL_MAX_CELLS}`;
  }
  return undefined;
}

export class ExcelParseError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "ExcelParseError";
  }
}

export function assertExcelLimits(sheets: readonly ParsedSheet[]): void {
  const cells = sheets.reduce(
    (total, sheet) => total + sheet.rows.length * sheet.columns.length,
    0,
  );
  const error = excelSheetLimitError(sheets.length, cells);
  if (error !== undefined) {
    throw new ExcelParseError(error);
  }
}


function headerRowIndexOf(matrix: string[][]): number {
  let firstNonEmpty = -1;
  for (let index = 0; index < matrix.length; index += 1) {
    const values = (matrix[index] ?? [])
      .map((cell) => cell.trim())
      .filter((cell) => cell !== "");
    if (values.length === 0) {
      continue;
    }
    if (firstNonEmpty === -1) {
      firstNonEmpty = index;
    }
    if (values.length < 2) {
      continue;
    }
    const distinct = new Set(values).size;
    if (distinct >= Math.min(3, values.length)) {
      return index;
    }
  }
  return firstNonEmpty;
}

/**
 * Turns a raw string matrix into a sheet: header is the first non-empty row
 * that looks like a table header (skipping merged title/metadata banners),
 * trailing empty rows are dropped, and every row is padded to the widest one.
 */
export function sheetFromMatrix(input: {
  index: number;
  name: string;
  matrix: string[][];
}): ParsedSheet | undefined {
  const headerIndex = headerRowIndexOf(input.matrix);
  if (headerIndex === -1) {
    return undefined;
  }
  const width = input.matrix.reduce((max, row) => Math.max(max, row.length), 1);
  const padded = input.matrix.map((row) =>
    Array.from({ length: width }, (_, column) => {
      const cell = row[column];
      return cell === undefined || cell === "" ? null : cell;
    }),
  );
  let end = padded.length;
  while (end > headerIndex + 1 && padded[end - 1]!.every((cell) => cell === null)) {
    end -= 1;
  }
  const header = padded[headerIndex]!;
  return {
    index: input.index,
    name: input.name,
    headerRow: headerIndex + 1,
    columns: buildParsedColumns(header.map((cell) => cell ?? "")),
    rows: padded.slice(headerIndex + 1, end),
  };
}
