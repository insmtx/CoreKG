import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  EXCEL_MAX_CELLS,
  ExcelParseError,
  excelSheetLimitError,
  parseCsv,
  parseWorkbook,
} from "../src/index.js";

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function xlsxOf(build: (workbook: ExcelJS.Workbook) => void): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  build(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe("xlsx parser", () => {
  it("uses the first non-empty row as header and skips empty sheets", async () => {
    const bytes = await xlsxOf((workbook) => {
      const people = workbook.addWorksheet("People");
      people.addRow([]);
      people.addRow(["name", "age", "when"]);
      people.addRow(["alice", 30, new Date("2026-01-02T03:04:05.000Z")]);
      workbook.addWorksheet("Empty");
    });
    const sheets = await parseWorkbook({ bytes, mimeType: XLSX_MIME, fileName: "book.xlsx" });
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toMatchObject({
      index: 0,
      name: "People",
      headerRow: 2,
      columns: [
        { sourceName: "name", name: "c1", type: "text" },
        { sourceName: "age", name: "c2", type: "text" },
        { sourceName: "when", name: "c3", type: "text" },
      ],
      rows: [["alice", "30", "2026-01-02T03:04:05.000Z"]],
    });
  });

  it("skips merged title and metadata rows when finding the header", async () => {
    const bytes = await xlsxOf((workbook) => {
      const sheet = workbook.addWorksheet("清单");
      sheet.addRow(["表1：钻机配套清单", "表1：钻机配套清单", "表1：钻机配套清单"]);
      sheet.addRow(["序号", "设备", "数量"]);
      sheet.addRow(["1", "井架", "1"]);
    });
    const [sheet] = await parseWorkbook({ bytes, mimeType: XLSX_MIME, fileName: "list.xlsx" });
    expect(sheet).toMatchObject({
      name: "清单",
      headerRow: 2,
      columns: [
        { sourceName: "序号", name: "c1" },
        { sourceName: "设备", name: "c2" },
        { sourceName: "数量", name: "c3" },
      ],
      rows: [["1", "井架", "1"]],
    });
  });

  it("keeps placeholders and joins rich text", async () => {
    const bytes = await xlsxOf((workbook) => {
      const sheet = workbook.addWorksheet("Mixed");
      sheet.addRow(["a", "b", "c"]);
      sheet.addRow([
        { richText: [{ text: "bold" }, { text: " text" }] },
        null,
        { text: "link", hyperlink: "https://example.test" },
      ]);
    });
    const [sheet] = await parseWorkbook({ bytes, mimeType: XLSX_MIME, fileName: "x.xlsx" });
    expect(sheet!.rows).toEqual([["bold text", null, "link"]]);
  });

  it("ignores formatting-only far cells and reads sparse rows/columns", async () => {
    const bytes = await xlsxOf((workbook) => {
      const sheet = workbook.addWorksheet("Sparse");
      sheet.getCell(1, 1).value = "name";
      sheet.getCell(1, 2).value = "value";
      sheet.getCell(2, 1).value = "alpha";
      sheet.getCell(2, 2).value = 1;
      // Formatting far outside the populated range must not widen the matrix.
      const formatted = sheet.getCell(3000, 500);
      formatted.value = "";
      formatted.font = { bold: true };
    });
    const [sheet] = await parseWorkbook({ bytes, mimeType: XLSX_MIME, fileName: "sparse.xlsx" });
    expect(sheet!.columns).toHaveLength(2);
    expect(sheet!.rows).toEqual([["alpha", "1"]]);
  });

  it("rejects more than 50 sheets and more than one million cells", async () => {
    const bytes = await xlsxOf((workbook) => {
      for (let index = 0; index < 51; index += 1) {
        const sheet = workbook.addWorksheet(`S${index}`);
        sheet.addRow(["value"]);
        sheet.addRow([String(index)]);
      }
    });
    await expect(
      parseWorkbook({ bytes, mimeType: XLSX_MIME, fileName: "many.xlsx" }),
    ).rejects.toBeInstanceOf(ExcelParseError);
    expect(excelSheetLimitError(1, EXCEL_MAX_CELLS + 1)).toMatch(/too_many_cells/);
  });

  it("rejects a corrupt workbook", async () => {
    await expect(
      parseWorkbook({
        bytes: Buffer.from("not a zip"),
        mimeType: XLSX_MIME,
        fileName: "bad.xlsx",
      }),
    ).rejects.toMatchObject({ reason: "invalid_xlsx" });
  });
});

describe("csv parser", () => {
  it("maps the header and keeps quoted commas", () => {
    const sheets = parseCsv(
      Buffer.from('name,note\n"alice","a, b"\n\nbob,plain\n'),
      "people.csv",
    );
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toMatchObject({
      name: "people",
      headerRow: 1,
      columns: [
        { sourceName: "name", name: "c1" },
        { sourceName: "note", name: "c2" },
      ],
      rows: [
        ["alice", "a, b"],
        ["bob", "plain"],
      ],
    });
  });

  it("rejects an empty csv", () => {
    expect(() => parseCsv(Buffer.from("\n"), "empty.csv")).toThrow(/empty_workbook/);
  });
});
