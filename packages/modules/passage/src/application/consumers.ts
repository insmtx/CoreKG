import type { ConsumerRegistry } from "@corekg/framework";
import type { PassageIndexEnqueuer } from "./index-enqueuer.js";

/** Enqueues indexing for parsed text versions; Excel versions are not indexed. */
export function registerPassageConsumers(
  registry: ConsumerRegistry,
  enqueuer: PassageIndexEnqueuer,
): void {
  registry.register("document.parsed", "passage-index", async (event) => {
    const payload = event.payload as { kind?: string; version_id?: string };
    if (payload.kind !== "text") {
      return;
    }
    const versionId = Number(payload.version_id);
    if (!Number.isInteger(versionId) || versionId <= 0) {
      throw new Error("document.parsed missing version_id");
    }
    await enqueuer.submit(versionId);
  });
}
