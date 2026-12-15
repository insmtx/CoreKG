import type { ExcelQaService, ExcelQueryPort, ExcelSheetRef } from "@corekg/context";

export function sheetOf(publicId: string, namespaceId = 10): ExcelSheetRef {
  return {
    id: publicId.length,
    publicId,
    orgId: 1,
    namespaceId,
    spaceId: namespaceId,
    documentId: 1,
    documentVersionId: 1,
    sheetIndex: 1,
    sheetName: "Sheet1",
    headerRow: 1,
    totalRows: 2,
    totalColumns: 1,
    columns: [{ sourceName: "名称", name: "c1", type: "text" }],
    dataTable: "excel_data_test",
    status: "active",
  };
}

export const fakeExcel = {
  tables: {
    findSheets: async (_orgId: number, publicIds: string[]) =>
      publicIds.map((publicId) => sheetOf(publicId)),
    sheetDdl: () => [],
    runSelect: async () => ({ columns: [], rows: [] }),
  } as ExcelQueryPort,
  service: {
    ask: async ({ sheets }: { sheets: ExcelSheetRef[] }) => ({
      answer: "excel answer",
      sql: "select 1",
      columns: ["c1"],
      rows: [["1"]],
      sheets: sheets.map((sheet) => ({ id: sheet.publicId, name: sheet.sheetName })),
    }),
  } as unknown as ExcelQaService,
};
