import type { EventEnvelope } from "@corekg/contracts";
import type { ConsumerRegistry, JobHandler, JobQueue } from "@corekg/framework";
import type { ElasticsearchIndexService } from "./elasticsearch-index-service.js";

export const SEARCH_PROJECTION_QUEUE = "search_projection";
export const SEARCH_PROJECTION_JOB_TYPE = "search.es_sync";
export const SEARCH_RECONCILE_JOB_TYPE = "search.reconcile";

type EsSyncAction =
  | { action: "sync_version"; versionId: number }
  | { action: "delete_version"; versionId: number }
  | { action: "version_switched"; fromVersionId: number | null; toVersionId: number | null }
  | { action: "delete_document"; documentId: number };

function positiveId(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function registerElasticsearchConsumers(
  registry: ConsumerRegistry,
  deps: { jobs: Pick<JobQueue, "submit"> },
): void {
  const submit = async (
    event: EventEnvelope,
    payload: EsSyncAction,
  ): Promise<void> => {
    await deps.jobs.submit({
      queue: SEARCH_PROJECTION_QUEUE,
      jobType: SEARCH_PROJECTION_JOB_TYPE,
      orgId: Number(event.org_id) || 0,
      namespaceId: Number(event.namespace_id) || 0,
      idempotencyKey: `es_sync:${event.event_id}:${payload.action}`,
      payload,
      maxAttempts: 5,
    });
  };

  registry.register("passage.created", "es-projection", async (event) => {
    const payload = event.payload as { document_version_id?: unknown };
    const versionId = positiveId(payload.document_version_id);
    if (versionId === null) {
      throw new Error("passage.created missing document_version_id");
    }
    await submit(event, { action: "sync_version", versionId });
  });

  registry.register("passage.invalidated", "es-projection", async (event) => {
    const payload = event.payload as { document_version_id?: unknown };
    const versionId = positiveId(payload.document_version_id);
    if (versionId === null) {
      throw new Error("passage.invalidated missing document_version_id");
    }
    await submit(event, { action: "delete_version", versionId });
  });

  registry.register("index.switched", "es-projection", async (event) => {
    const payload = event.payload as {
      from_version_id?: unknown;
      to_version_id?: unknown;
    };
    await submit(event, {
      action: "version_switched",
      fromVersionId: positiveId(payload.from_version_id),
      toVersionId: positiveId(payload.to_version_id),
    });
  });

  registry.register("document.deleted", "es-projection", async (event) => {
    const payload = event.payload as { document_id?: unknown };
    const documentId = positiveId(payload.document_id);
    if (documentId === null) {
      throw new Error("document.deleted missing document_id");
    }
    await submit(event, { action: "delete_document", documentId });
  });
}

export function createElasticsearchSyncJobHandler(deps: {
  service: ElasticsearchIndexService;
}): JobHandler {
  return async (job) => {
    const payload = job.payload as Partial<EsSyncAction> | null;
    if (payload === null || typeof payload !== "object" || typeof payload.action !== "string") {
      throw new Error("es_sync payload action required");
    }
    switch (payload.action) {
      case "sync_version": {
        const versionId = positiveId((payload as { versionId?: unknown }).versionId);
        if (versionId === null) {
          throw new Error("es_sync versionId required");
        }
        await deps.service.syncVersion(versionId);
        return;
      }
      case "delete_version": {
        const versionId = positiveId((payload as { versionId?: unknown }).versionId);
        if (versionId === null) {
          throw new Error("es_sync versionId required");
        }
        await deps.service.deleteVersion(versionId);
        return;
      }
      case "version_switched": {
        const fromVersionId = positiveId(
          (payload as { fromVersionId?: unknown }).fromVersionId,
        );
        const toVersionId = positiveId((payload as { toVersionId?: unknown }).toVersionId);
        if (fromVersionId !== null) {
          await deps.service.deleteVersion(fromVersionId);
        }
        if (toVersionId !== null) {
          await deps.service.syncVersion(toVersionId);
        }
        return;
      }
      case "delete_document": {
        const documentId = positiveId(
          (payload as { documentId?: unknown }).documentId,
        );
        if (documentId === null) {
          throw new Error("es_sync documentId required");
        }
        await deps.service.deleteDocument(documentId);
        return;
      }
      default:
        throw new Error(`unknown es_sync action: ${String(payload.action)}`);
    }
  };
}

export function createElasticsearchReconcileJobHandler(deps: {
  service: ElasticsearchIndexService;
}): JobHandler {
  return async (job) => {
    const payload = (job.payload ?? {}) as { namespaceId?: unknown };
    const namespaceId = positiveId(payload.namespaceId);
    await deps.service.reconcile(
      namespaceId === null ? {} : { namespaceId },
    );
  };
}
