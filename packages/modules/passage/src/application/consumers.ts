import type { ConsumerRegistry } from "@corekg/framework";
import type { PassageIndexEnqueuer } from "./index-enqueuer.js";
import type { PassageService } from "./passage-service.js";

/** Enqueues indexing for parsed text and Excel versions. */
export function registerPassageConsumers(
  registry: ConsumerRegistry,
  deps: {
    enqueuer: PassageIndexEnqueuer;
    service: PassageService;
    /** Pipeline mode drives indexing through run steps instead of document.parsed. */
    pipelineEnabled?: boolean;
  },
): void {
  if (deps.pipelineEnabled !== true) {
    registry.register("document.parsed", "passage-index", async (event) => {
      const payload = event.payload as {
        kind?: string;
        version_id?: string;
        reparse?: boolean;
      };
      if (payload.kind !== "text" && payload.kind !== "excel") {
        return;
      }
      const versionId = Number(payload.version_id);
      if (!Number.isInteger(versionId) || versionId <= 0) {
        throw new Error("document.parsed missing version_id");
      }
      await deps.enqueuer.submit(
        versionId,
        payload.reparse === true ? { reparseKey: event.event_id } : undefined,
      );
    });
  }

  registry.register("document.deleted", "passage-invalidate", async (event) => {
    const payload = event.payload as { document_id?: string };
    const documentId = Number(payload.document_id);
    if (!Number.isInteger(documentId) || documentId <= 0) {
      throw new Error("document.deleted missing document_id");
    }
    await deps.service.invalidateDocument({ documentId });
  });
}
