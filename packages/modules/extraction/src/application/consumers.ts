import {
  allowAllPluginGate,
  type ConsumerRegistry,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { ExtractionRun } from "../domain/extraction.js";

export interface PassageCreatedTrigger {
  triggerVersion(input: {
    orgId: Id;
    namespaceId: Id;
    versionId: Id;
    createdBy?: Id;
  }): Promise<ExtractionRun | undefined>;
}

/** Indexing finished in a namespace; queue extraction for that namespace's graph only. */
export function registerExtractionConsumers(
  registry: ConsumerRegistry,
  deps: { trigger: PassageCreatedTrigger; gate?: NamespacePluginGate },
): void {
  const gate = deps.gate ?? allowAllPluginGate;
  registry.register("passage.created", "extraction", async (event) => {
    const payload = event.payload as { document_version_id?: string };
    const versionId = Number(payload.document_version_id);
    if (!Number.isInteger(versionId) || versionId <= 0) {
      throw new Error("passage.created missing document_version_id");
    }
    const orgId = Number(event.org_id);
    const namespaceId = Number(event.namespace_id);
    if (
      !Number.isInteger(orgId) ||
      orgId <= 0 ||
      !Number.isInteger(namespaceId) ||
      namespaceId <= 0
    ) {
      throw new Error("passage.created missing org_id or namespace_id");
    }
    if (!(await gate.isEnabled(namespaceId, "semantic.graph"))) {
      return;
    }
    await deps.trigger.triggerVersion({ orgId, namespaceId, versionId });
  });
}
