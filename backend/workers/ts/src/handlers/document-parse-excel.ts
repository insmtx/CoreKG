import type { Db, JobHandler, ObjectStoragePort } from "@corekg/framework";
import { createExcelImporter } from "@corekg/document";
import {
  ExcelParseError,
  createProcessingServices,
  parseWorkbook,
} from "@corekg/processing";

/**
 * Excel parsing runs in the TS worker: download the version, build sheets, then
 * import them and settle the version in one transaction. Bad files fail the
 * version immediately instead of being retried five times.
 */
export function createExcelParseHandler(db: Db, storage: ObjectStoragePort): JobHandler {
  const services = createProcessingServices(db, {
    storage,
    excelImporter: createExcelImporter(db),
  });
  return async (job) => {
    const source = await services.parse.source(job.publicId, job.lockedBy);
    let sheets;
    try {
      sheets = await parseWorkbook({
        bytes: source.bytes,
        mimeType: source.mimeType,
        fileName: source.fileName,
      });
    } catch (error) {
      if (error instanceof ExcelParseError) {
        await services.parse
          .fail(job.publicId, job.lockedBy, error.reason)
          .catch(() => undefined);
        return;
      }
      throw error;
    }
    await services.parse.completeExcel(job.publicId, job.lockedBy, sheets);
  };
}
