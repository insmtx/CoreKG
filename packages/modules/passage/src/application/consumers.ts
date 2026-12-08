import type { ConsumerRegistry } from "@corekg/framework";
import type { PassageIndexEnqueuer } from "./index-enqueuer.js";
import type { PassageService } from "./passage-service.js";

/** Enqueues indexing for parsed text versions; Excel versions are not indexed. */
export function registerPassageConsumers(
  registry: ConsumerRegistry,
  deps: { enqueuer: PassageIndexEnqueuer; service: PassageService },
): void {
  registry.register("document.parsed", "passage-index", async (event) => {
    const payload = event.payload as { kind?: string; version_id?: string; run_id?: string };
    // Pipeline-managed parses are indexed by the pipeline index step, not this legacy enqueue.
    if (payload.run_id !== undefined) {
      return;
    }
    if (payload.kind !== "text") {
      return;
    }
    const versionId = Number(payload.version_id);
    if (!Number.isInteger(versionId) || versionId <= 0) {
      throw new Error("document.parsed missing version_id");
    }
    await deps.enqueuer.submit(versionId);
  });

  registry.register("document.deleted", "passage-invalidate", async (event) => {
    const payload = event.payload as { document_id?: string };
    const documentId = Number(payload.document_id);
    if (!Number.isInteger(documentId) || documentId <= 0) {
      throw new Error("document.deleted missing document_id");
    }
    await deps.service.invalidateDocument({ documentId });
  });
}
