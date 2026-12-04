import type { Db, JobHandler } from "@corekg/framework";
import { createDocumentIngest } from "@corekg/document";
import { createObjectStorage, createSourceConnectors } from "@corekg/integrations";
import { PARSE_EXCEL_JOB_TYPE, createParseEnqueuer } from "@corekg/processing";
import { createSourceSyncService, SYNC_JOB_TYPE } from "@corekg/source";
import { createExcelParseHandler } from "./handlers/document-parse-excel.js";

/** Job handlers need the module db, so they are built after startup connects. */
export function createHandlers(db: Db): Record<string, JobHandler> {
  const storage = createObjectStorage();
  const documents = createDocumentIngest({
    db,
    storage,
    parseQueue: createParseEnqueuer(db, { storage }),
  });
  const sync = createSourceSyncService(db, documents, createSourceConnectors());

  return {
    [PARSE_EXCEL_JOB_TYPE]: createExcelParseHandler(db, storage),
    [SYNC_JOB_TYPE]: async (job) => {
      const payload = job.payload as { syncRecordId?: number };
      if (!Number.isInteger(payload.syncRecordId)) {
        throw new Error("sync_record_id_required");
      }
      await sync.run(payload.syncRecordId as number);
    },
  };
}
