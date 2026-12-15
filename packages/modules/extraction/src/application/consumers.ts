import type { ConsumerRegistry } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { ExtractionRun } from "../domain/extraction.js";

export interface PassageCreatedTrigger {
  triggerVersion(input: {
    orgId: Id;
    spaceId: Id;
    versionId: Id;
    createdBy?: Id;
  }): Promise<ExtractionRun | undefined>;
}

/** Indexing finished in a graph space; queue extraction for that space's graph only. */
export function registerExtractionConsumers(
  registry: ConsumerRegistry,
  deps: { trigger: PassageCreatedTrigger },
): void {
  registry.register("passage.created", "extraction", async (event) => {
    const payload = event.payload as { document_version_id?: string };
    const versionId = Number(payload.document_version_id);
    if (!Number.isInteger(versionId) || versionId <= 0) {
      throw new Error("passage.created missing document_version_id");
    }
    const orgId = Number(event.org_id);
    const spaceId = Number(event.space_id);
    if (!Number.isInteger(orgId) || orgId <= 0 || !Number.isInteger(spaceId) || spaceId <= 0) {
      throw new Error("passage.created missing org_id or space_id");
    }
    await deps.trigger.triggerVersion({ orgId, spaceId, versionId });
  });
}
