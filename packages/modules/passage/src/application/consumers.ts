import type { ConsumerRegistry } from "@corekg/framework";
import type { PassageService } from "./passage-service.js";

/** Invalidates passages when their document is deleted. */
export function registerPassageConsumers(
  registry: ConsumerRegistry,
  deps: { service: PassageService },
): void {
  registry.register("document.deleted", "passage-invalidate", async (event) => {
    const payload = event.payload as { document_id?: string };
    const documentId = Number(payload.document_id);
    if (!Number.isInteger(documentId) || documentId <= 0) {
      throw new Error("document.deleted missing document_id");
    }
    await deps.service.invalidateDocument({ documentId });
  });
}
