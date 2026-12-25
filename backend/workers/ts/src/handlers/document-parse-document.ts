import type { Db, JobHandler, ObjectStoragePort } from "@corekg/framework";
import {
  LEGACY_OFFICE_TARGETS,
  OfficeConversionError,
  ParserError,
  createProcessingServices,
  runParserHandler,
  type ExternalOperationRunner,
  type LegacyOfficeConverter,
  type ParserName,
} from "@corekg/processing";

export interface DocumentParseHandlerOptions {
  officeConverter?: LegacyOfficeConverter;
  externalOperations?: ExternalOperationRunner;
}

/**
 * TS document parsers (docx/pptx/html) build IR then reuse the normal complete
 * path. Legacy .doc/.ppt files are first converted to OOXML via LibreOffice.
 */
export function createDocumentParseHandler(
  db: Db,
  storage: ObjectStoragePort,
  options: DocumentParseHandlerOptions = {},
): JobHandler {
  const services = createProcessingServices(db, {
    storage,
    ...(options.externalOperations === undefined
      ? {}
      : { externalOperations: options.externalOperations }),
  });
  return async (job) => {
    const payload = job.payload as { parser?: ParserName; documentVersionId?: number };
    if (typeof payload.parser !== "string" || payload.parser === "") {
      throw new Error("parser_required");
    }
    if (!Number.isInteger(payload.documentVersionId) || (payload.documentVersionId ?? 0) <= 0) {
      throw new Error("document_version_id_required");
    }
    const source = await services.parse.source(job.publicId, job.lockedBy);
    let parser: ParserName = payload.parser;
    let bytes = source.bytes;
    if (parser === "doc" || parser === "ppt") {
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
        const target = parser === "doc" ? LEGACY_OFFICE_TARGETS.doc : LEGACY_OFFICE_TARGETS.ppt;
        const converted = await converter.convert({
          bytes,
          fileName: source.fileName,
          target,
        });
        bytes = converted.bytes;
        parser = target;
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
    try {
      const ir = await runParserHandler(parser, {
        bytes,
        documentVersionId: payload.documentVersionId as number,
        fileName: source.fileName,
      });
      await services.parse.complete(job.publicId, job.lockedBy, ir);
    } catch (error) {
      if (error instanceof ParserError) {
        await services.parse
          .fail(job.publicId, job.lockedBy, error.reason)
          .catch(() => undefined);
        return;
      }
      throw error;
    }
  };
}
