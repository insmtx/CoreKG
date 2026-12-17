import type { Db, JobHandler, ObjectStoragePort } from "@corekg/framework";
import {
  ParserError,
  createProcessingServices,
  runParserHandler,
  type ParserName,
} from "@corekg/processing";

/** TS document parsers (docx/pptx/html) build IR then reuse the normal complete path. */
export function createDocumentParseHandler(db: Db, storage: ObjectStoragePort): JobHandler {
  const services = createProcessingServices(db, { storage });
  return async (job) => {
    const payload = job.payload as { parser?: ParserName; documentVersionId?: number };
    if (typeof payload.parser !== "string" || payload.parser === "") {
      throw new Error("parser_required");
    }
    if (!Number.isInteger(payload.documentVersionId) || (payload.documentVersionId ?? 0) <= 0) {
      throw new Error("document_version_id_required");
    }
    const source = await services.parse.source(job.publicId, job.lockedBy);
    try {
      const ir = await runParserHandler(payload.parser, {
        bytes: source.bytes,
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
