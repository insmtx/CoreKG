import { createHash } from "node:crypto";
import { allowAllPluginGate, createId, withTransaction } from "@corekg/framework";
import type { OutboxWriter } from "@corekg/framework";
import { isFullSyncCursor, sourcePluginKey, type Source } from "../domain/source.js";
import type {
  ExternalItem,
  IngestResult,
  SourceConnector,
  SyncServiceDeps,
} from "./ports.js";

export class SyncService {
  constructor(private readonly deps: SyncServiceDeps) {}

  async run(recordId: number): Promise<void> {
    const record = await this.deps.repository.findSyncRecord(recordId);
    if (record === undefined || record.result !== "running") {
      return;
    }
    const source = await this.deps.repository.findById(record.sourceId);
    if (source === undefined || source.status === "deleted") {
      await this.finish(record.id, {
        result: "failed",
        counts: { created: 0, updated: 0, deleted: 0, failed: 0 },
        error: "source_not_found",
        cursor: record.cursorBefore,
      });
      return;
    }
    const connector = this.deps.connectors.get(source.sourceType);
    if (source.status !== "active" || connector === undefined) {
      await this.finish(record.id, {
        result: "failed",
        counts: { created: 0, updated: 0, deleted: 0, failed: 0 },
        error: source.status !== "active" ? "source_disabled" : "connector_missing",
        cursor: record.cursorBefore,
      });
      return;
    }

    // Source plugin disabled: fail the record without touching the connector.
    const gate = this.deps.gate ?? allowAllPluginGate;
    const pluginKey = sourcePluginKey(source.sourceType);
    if (!(await gate.isEnabled(source.namespaceId, pluginKey))) {
      await this.finish(record.id, {
        result: "failed",
        counts: { created: 0, updated: 0, deleted: 0, failed: 0 },
        error: `plugin_disabled:${pluginKey}`,
        cursor: record.cursorBefore,
      });
      return;
    }

    const counts = { created: 0, updated: 0, deleted: 0, failed: 0 };
    const errors: string[] = [];
    const seen = new Set<string>();
    const cursorBefore = record.cursorBefore;
    let cursor = cursorBefore;
    let exhausted = false;
    let trackedByExternalId:
      | Map<string, { externalId: string; documentId: number; documentPublicId: string }>
      | undefined;
    const trackedDocuments = async (): Promise<
      Map<string, { externalId: string; documentId: number; documentPublicId: string }>
    > => {
      if (trackedByExternalId === undefined) {
        trackedByExternalId = new Map(
          (await this.deps.repository.listTrackedDocuments(source.id)).map((document) => [
            document.externalId,
            document,
          ]),
        );
      }
      return trackedByExternalId;
    };
    try {
      const config =
        this.deps.configResolver === undefined
          ? source.config
          : await this.deps.configResolver(source);
      while (!exhausted) {
        const page = await connector.list({
          sourceId: source.id,
          config,
          cursor,
          limit: this.deps.pageSize ?? 50,
        });
        for (const item of page.items) {
          seen.add(item.externalId);
          if (item.deleted === true) {
            const tracked = await trackedDocuments();
            const document = tracked.get(item.externalId);
            if (document === undefined) {
              continue;
            }
            try {
              await this.deps.documents.delete({
                orgId: source.orgId,
                namespaceId: source.namespaceId,
                publicId: document.documentPublicId,
              });
            } catch {
              // A document deleted by another path stays deleted; count it either way.
            }
            tracked.delete(item.externalId);
            counts.deleted += 1;
            continue;
          }
          try {
            const outcome = await this.syncItem(source, connector, item);
            if (outcome === "created") {
              counts.created += 1;
            } else if (outcome === "updated") {
              counts.updated += 1;
            }
          } catch (error) {
            counts.failed += 1;
            if (errors.length < 3) {
              errors.push(`${item.externalId}: ${messageOf(error)}`);
            }
          }
        }
        cursor = page.nextCursor;
        exhausted = page.exhausted;
      }
      if (isFullSyncCursor(cursorBefore)) {
        counts.deleted += await this.deleteMissing(source, seen);
      }
    } catch (error) {
      await this.finish(record.id, {
        result: "failed",
        counts,
        error: messageOf(error),
        cursor: cursorBefore,
      });
      await this.deps.repository.setSyncState(source.id, "failed", new Date());
      return;
    }

    const result = counts.failed > 0 ? "partial" : "succeeded";
    await this.deps.repository.setCursor(source.id, cursor);
    await this.finish(record.id, {
      result,
      counts,
      error: errors.join("; "),
      cursor,
    });
    await this.deps.repository.setSyncState(
      source.id,
      result === "succeeded" ? "succeeded" : "failed",
      new Date(),
    );
  }

  private async syncItem(
    source: Source,
    connector: SourceConnector,
    item: ExternalItem,
  ): Promise<"created" | "updated" | "skipped"> {
    const fetched = await connector.fetch(item);
    const contentHash = createHash("sha256").update(fetched.bytes).digest("hex");
    const known = await this.deps.repository.findVersionByHash(
      source.id,
      item.externalId,
      contentHash,
    );
    if (known !== undefined) {
      return "skipped";
    }
    const latest = await this.deps.repository.latestVersion(source.id, item.externalId);
    const fileName = fileNameOf(item);
    const title = item.title?.trim() || item.externalId;
    const newDocument = latest?.documentPublicId === null || latest?.documentPublicId === undefined;
    const ingested: IngestResult =
      !newDocument
        ? await this.deps.documents.addVersion({
            orgId: source.orgId,
            namespaceId: source.namespaceId,
            documentPublicId: latest!.documentPublicId as string,
            fileName,
            mimeType: fetched.mime,
            body: fetched.bytes,
            actorId: 0,
          })
        : await this.deps.documents.create({
            orgId: source.orgId,
            namespaceId: source.namespaceId,
            sourceId: source.id,
            title,
            fileName,
            mimeType: fetched.mime,
            body: fetched.bytes,
            actorId: 0,
          });
    await this.deps.repository.insertVersion({
      publicId: createId(),
      orgId: source.orgId,
      namespaceId: source.namespaceId,
      sourceId: source.id,
      externalId: item.externalId,
      externalRevision: fetched.revision ?? item.revision ?? "",
      contentHash,
      mimeType: fetched.mime,
      storageUri: ingested.storageUri,
      documentId: ingested.documentId,
      documentVersionId: ingested.versionId,
    });
    return newDocument && ingested.created ? "created" : "updated";
  }

  private async deleteMissing(source: Source, seen: Set<string>): Promise<number> {
    let deleted = 0;
    const tracked = await this.deps.repository.listTrackedDocuments(source.id);
    for (const document of tracked) {
      if (seen.has(document.externalId)) {
        continue;
      }
      try {
        await this.deps.documents.delete({
          orgId: source.orgId,
          namespaceId: source.namespaceId,
          publicId: document.documentPublicId,
        });
        deleted += 1;
      } catch {
        // A document deleted by another path stays deleted; count it either way.
        deleted += 1;
      }
    }
    return deleted;
  }

  private async finish(
    recordId: number,
    input: {
      result: "succeeded" | "partial" | "failed";
      counts: { created: number; updated: number; deleted: number; failed: number };
      error: string;
      cursor: unknown;
    },
  ): Promise<void> {
    const record = await this.deps.repository.findSyncRecord(recordId);
    if (record === undefined) {
      return;
    }
    const source = await this.deps.repository.findById(record.sourceId);
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.finishSyncRecord(trx, recordId, {
        result: input.result,
        createdCount: input.counts.created,
        updatedCount: input.counts.updated,
        deletedCount: input.counts.deleted,
        failedCount: input.counts.failed,
        error: input.error,
        cursorAfter: input.cursor,
      });
      if (source !== undefined) {
        await this.appendSynced(trx, source, input.counts, input.result);
      }
    });
  }

  private async appendSynced(
    trx: Parameters<OutboxWriter["append"]>[0],
    source: Source,
    counts: { created: number; updated: number; failed: number },
    result: string,
  ): Promise<void> {
    await this.deps.outbox.append(trx, {
      event_id: createId(),
      event_type: "source.synced",
      event_version: 1,
      aggregate_type: "source",
      aggregate_id: String(source.id),
      aggregate_version: 1,
      org_id: String(source.orgId),
      namespace_id: String(source.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: createId(),
      payload: {
        source_id: String(source.id),
        document_count: counts.created + counts.updated,
        failed_count: counts.failed,
        result,
      },
    });
  }
}

function fileNameOf(item: ExternalItem): string {
  const fromUrl = item.url === undefined ? "" : basenameOf(item.url);
  if (fromUrl !== "") {
    return fromUrl;
  }
  const base = (item.title?.trim() || item.externalId).replaceAll(/[^\w.-]+/g, "_");
  return base === "" ? "source-item" : base;
}

function basenameOf(value: string): string {
  try {
    const path = new URL(value).pathname;
    const name = path.slice(path.lastIndexOf("/") + 1);
    return name === "" ? "" : name;
  } catch {
    return "";
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : "sync_failed";
}
