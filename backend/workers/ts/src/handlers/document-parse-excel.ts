import type { Db, JobHandler, ObjectStoragePort } from "@corekg/framework";
import { createExcelImporter } from "@corekg/document";
import {
  ExcelParseError,
  LEGACY_OFFICE_TARGETS,
  MODERN_OFFICE_MIME,
  OfficeConversionError,
  createProcessingServices,
  parseWorkbook,
  type ExternalOperationRunner,
  type LegacyOfficeConverter,
} from "@corekg/processing";

export interface ExcelParseHandlerOptions {
  officeConverter?: LegacyOfficeConverter;
  externalOperations?: ExternalOperationRunner;
}

/**
 * Excel parsing runs in the TS worker: download the version, build sheets, then
 * import them and settle the version in one transaction. Bad files fail the
 * version immediately instead of being retried five times. Legacy .xls files
 * are first converted to .xlsx via LibreOffice.
 */
export function createExcelParseHandler(
  db: Db,
  storage: ObjectStoragePort,
  options: ExcelParseHandlerOptions = {},
): JobHandler {
  const services = createProcessingServices(db, {
    storage,
    excelImporter: createExcelImporter(db),
    ...(options.externalOperations === undefined
      ? {}
      : { externalOperations: options.externalOperations }),
  });
  return async (job) => {
    const payload = job.payload as { parser?: string };
    const source = await services.parse.source(job.publicId, job.lockedBy);
    let bytes = source.bytes;
    let mimeType = source.mimeType;
    let fileName = source.fileName;
    const legacy =
      payload.parser === "xls" ||
      mimeType.split(";")[0]?.trim().toLowerCase() === "application/vnd.ms-excel" ||
      /\.xls$/i.test(fileName);
    if (legacy) {
      const converter = options.officeConverter;
      if (converter === undefined) {
        await services.parse
          .fail(
            job.publicId,
            job.lockedBy,
            "office_converter_unavailable:Install LibreOffice or set LIBREOFFICE_BIN",
          )
          .catch(() => undefined);
        return;
      }
      try {
        const converted = await converter.convert({
          bytes,
          fileName,
          target: LEGACY_OFFICE_TARGETS.xls,
        });
        bytes = converted.bytes;
        mimeType = MODERN_OFFICE_MIME.xlsx;
        fileName = converted.fileName;
      } catch (error) {
        if (error instanceof OfficeConversionError) {
          await services.parse
            .fail(job.publicId, job.lockedBy, error.reason)
            .catch(() => undefined);
          return;
        }
        throw error;
      }
    }
    let sheets;
    try {
      sheets = await parseWorkbook({
        bytes,
        mimeType,
        fileName,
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
