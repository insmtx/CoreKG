import type { Db } from "@corekg/framework";
import type { ExcelSheet } from "./domain/excel.js";
import { PostgresExcelRepository } from "./infrastructure/postgres-excel.repository.js";

/** Read-only Excel access the context module needs; sheet storage stays here. */
export interface ExcelQueryPort {
  findSheets(orgId: number, publicIds: string[]): Promise<ExcelSheet[]>;
  sheetDdl(sheets: ExcelSheet[]): string[];
  runSelect(
    sql: string,
    allowedTables: string[],
  ): Promise<{ columns: string[]; rows: string[][] }>;
}

/** Composition root for the context module's Excel query port. */
export function createExcelQueryPort(db: Db): ExcelQueryPort {
  const repository = new PostgresExcelRepository(db);
  return {
    findSheets: (orgId, publicIds) => repository.findSheets(orgId, publicIds),
    sheetDdl: (sheets) => repository.sheetDdl(sheets),
    runSelect: (query, allowedTables) => repository.runSelect(query, allowedTables),
  };
}
