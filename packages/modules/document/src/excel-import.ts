import type { Db } from "@corekg/framework";
import type { ExcelSheet, ExcelSheetInput } from "./domain/excel.js";
import type { ExcelVersionRef, Trx } from "./application/ports.js";
import { PostgresExcelRepository } from "./infrastructure/postgres-excel.repository.js";

export interface ExcelImporter {
  importSheets(
    trx: Trx,
    version: ExcelVersionRef,
    sheets: ExcelSheetInput[],
  ): Promise<Array<{ id: number; publicId: string; name: string }>>;
}

/** Composition root for processing's Excel import port. */
export function createExcelImporter(db: Db): ExcelImporter {
  const repository = new PostgresExcelRepository(db);
  return {
    async importSheets(trx, version, sheets) {
      const imported: ExcelSheet[] = await repository.importSheets(trx, version, sheets);
      return imported.map((sheet) => ({
        id: sheet.id,
        publicId: sheet.publicId,
        name: sheet.sheetName,
      }));
    },
  };
}
