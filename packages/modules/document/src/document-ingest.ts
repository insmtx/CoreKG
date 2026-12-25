import type { Db, NamespacePluginGate, ObjectStoragePort, OutboxWriter } from "@corekg/framework";
import { PostgresOutboxWriter } from "@corekg/framework";
import { DocumentService } from "./application/document-service.js";
import type { PipelineStarter } from "./application/ports.js";
import { PostgresDocumentRepository } from "./infrastructure/postgres-document.repository.js";

export interface IngestResult {
  documentId: number;
  documentPublicId: string;
  versionId: number;
  storageUri: string;
  contentHash: string;
  created: boolean;
}

export interface DocumentIngest {
  create(input: {
    orgId: number;
    namespaceId: number;
    sourceId: number;
    title: string;
    fileName: string;
    mimeType: string;
    body: Buffer;
    actorId: number;
  }): Promise<IngestResult>;
  addVersion(input: {
    orgId: number;
    namespaceId: number;
    documentPublicId: string;
    fileName: string;
    mimeType: string;
    body: Buffer;
    actorId: number;
  }): Promise<IngestResult>;
  delete(input: { orgId: number; namespaceId: number; publicId: string }): Promise<void>;
  /** Indexing progress; the passage module owns the caller side. */
  setIndexStatus(input: {
    versionId: number;
    status: "indexing" | "indexed" | "failed";
    error?: string;
  }): Promise<void>;
  recordIndexStats?(input: {
    versionId: number;
    chunkCount: number;
    durationMs: number;
  }): Promise<void>;
  /** Fenced pipeline publish: indexed + published_run_id inside the publish transaction. */
  markPublishedInTransaction(
    trx: import("./application/ports.js").Trx,
    input: { versionId: number; runId: number },
  ): Promise<void>;
  switchCurrentVersion(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    documentId: number;
    versionId: number;
    embeddingProfileId: number | null;
    beforeSwitch?: (trx: import("./application/ports.js").Trx) => Promise<void>;
    onSwitched?: (
      trx: import("./application/ports.js").Trx,
      result: { previousVersionId: number | null },
    ) => Promise<void>;
  }): Promise<{ previousVersionId: number | null }>;
}

/** Structural port used by source sync; keeps that module off document internals. */
export function createDocumentIngest(deps: {
  db: Db;
  storage: ObjectStoragePort;
  pipelineStarter: PipelineStarter;
  outbox?: OutboxWriter;
  gate?: NamespacePluginGate;
}): DocumentIngest {
  const service = new DocumentService({
    db: deps.db,
    repository: new PostgresDocumentRepository(deps.db),
    storage: deps.storage,
    outbox: deps.outbox ?? new PostgresOutboxWriter(),
    pipelineStarter: deps.pipelineStarter,
    ...(deps.gate === undefined ? {} : { gate: deps.gate }),
  });
  const resultOf = (result: {
    document: { id: number; publicId: string };
    version: { id: number; storageUri: string; contentHash: string };
    created: boolean;
  }): IngestResult => ({
    documentId: result.document.id,
    documentPublicId: result.document.publicId,
    versionId: result.version.id,
    storageUri: result.version.storageUri,
    contentHash: result.version.contentHash,
    created: result.created,
  });
  return {
    async create(input) {
      return resultOf(
        await service.create({
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          sourceId: input.sourceId,
          actorId: input.actorId,
          parentId: null,
          title: input.title,
          fileName: input.fileName,
          mimeType: input.mimeType,
          body: input.body,
        }),
      );
    },
    async addVersion(input) {
      return resultOf(
        await service.addVersion(input.orgId, input.namespaceId, input.documentPublicId, {
          actorId: input.actorId,
          fileName: input.fileName,
          mimeType: input.mimeType,
          body: input.body,
        }),
      );
    },
    async delete(input) {
      await service.softDelete(input.orgId, input.namespaceId, 0, input.publicId);
    },
    async setIndexStatus(input) {
      await service.setIndexStatus(input);
    },
    async recordIndexStats(input) {
      await service.recordIndexStats(input);
    },
    async markPublishedInTransaction(trx, input) {
      await service.markPublishedInTransaction(trx, input);
    },
    async switchCurrentVersion(input) {
      return service.switchCurrentVersion(input);
    },
  };
}
