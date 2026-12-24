import { describe, expect, it } from "vitest";
import { buildExcelIr, validateIr, type ParsedSheet } from "../src/index.js";

const sheetWithRows = (
  index: number,
  name: string,
  rowCount: number,
): ParsedSheet => ({
  index,
  name,
  headerRow: 1,
  columns: [
    { sourceName: "设备", name: "c1", type: "text" },
    { sourceName: "数量", name: "c2", type: "text" },
  ],
  rows: Array.from({ length: rowCount }, (_, rowIndex) => [
    `设备${rowIndex + 1}`,
    String(rowIndex + 1),
  ]),
});

describe("buildExcelIr", () => {
  it("builds sheet headings, row-range table passages and preserves headers", () => {
    const ir = validateIr(
      buildExcelIr({
        documentVersionId: 3,
        fileName: "清单.xlsx",
        sheets: [
          sheetWithRows(0, "钻机配置清单", 12),
          { index: 1, name: "备注", headerRow: 1, columns: [], rows: [] },
        ],
      }),
    );
    expect(ir.metadata).toMatchObject({
      parser: "excel",
      parser_version: "1.1.0",
      page_count: 2,
    });
    expect(
      ir.blocks.map((block) => [block.type, block.level ?? null, block.text, block.location.page]),
    ).toEqual([
      ["heading", 1, "钻机配置清单", 1],
      ["heading", 2, "行 2–11", 1],
      ["table", null, "", 1],
      ["heading", 2, "行 12–13", 1],
      ["table", null, "", 1],
      ["heading", 1, "备注", 2],
    ]);
    const first = ir.blocks[2]!.table!;
    expect(first.header_rows).toBe(1);
    expect(first.cells[0]).toEqual(["行", "设备", "数量"]);
    expect(first.cells[1]).toEqual(["2", "设备1", "1"]);
    expect(first.cells[first.cells.length - 1]).toEqual(["11", "设备10", "10"]);
    expect(first.cells).toHaveLength(11);
    expect(ir.blocks[4]!.table?.cells).toEqual([
      ["行", "设备", "数量"],
      ["12", "设备11", "11"],
      ["13", "设备12", "12"],
    ]);
  });
});
