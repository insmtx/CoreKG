import { createHash } from "node:crypto";
import type { EventEnvelope, EventType } from "@corekg/contracts";
import {
  AppError,
  allowAllPluginGate,
  createId,
  getRequestContext,
  withTransaction,
  writeAuditLog,
} from "@corekg/framework";
import {
  canSwitchCurrent,
  isPurgeable,
  nextVersionNo,
  storageKeyOf,
  type Document,
  type DocumentNode,
  type DocumentVersion,
} from "../domain/document.js";
import type { DocumentTreeNode } from "./ports.js";
import type {
  CreateDocumentInput,
  CreateDocumentResult,
  DocumentServiceDeps,
  ListDocumentsFilter,
  Trx,
  VersionUpload,
} from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("document_not_found", 404, "document_not_found");
const CONFLICT = (message: string): AppError => new AppError("document_conflict", 409, message);
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export class DocumentService {
  private readonly now: () => Date;

  constructor(private readonly deps: DocumentServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Every uploaded document needs `source.file`; Excel content additionally
   * needs `document.excel`. Checks run before any database or storage write.
   */
  private async requireContentEnabled(
    namespaceId: number,
    mimeType: string,
    fileName: string,
  ): Promise<void> {
    const gate = this.deps.gate ?? allowAllPluginGate;
    await gate.requireEnabled(namespaceId, "source.file");
    if (contentKindOf(mimeType, fileName) === "excel") {
      await gate.requireEnabled(namespaceId, "document.excel");
    }
  }

  async create(input: CreateDocumentInput): Promise<CreateDocumentResult> {
    await this.requireContentEnabled(input.namespaceId, input.mimeType, input.fileName);
    const contentHash = sha256(input.body);
    // Same bytes anywhere in the namespace reuse the existing document/version.
    const existingByHash = await this.deps.repository.findVersionByNamespaceHash(
      input.namespaceId,
      contentHash,
    );
    if (existingByHash !== undefined) {
      const document = await this.deps.repository.findDocumentById(existingByHash.documentId);
      if (document !== undefined && document.status === "active") {
        return { document, version: existingByHash, created: false };
      }
    }
    const existingNode = await this.deps.repository.findNodeByName(
      input.namespaceId,
      input.parentId,
      input.title,
    );
    if (existingNode !== undefined) {
      if (existingNode.isDir || existingNode.documentId === null) {
        throw CONFLICT("node_name_taken");
      }
      const document = await this.deps.repository.findDocumentById(existingNode.documentId);
      if (document === undefined) {
        throw NOT_FOUND();
      }
      return this.addVersionToDocument(document, input);
    }

    const publicId = createId();
    const key = storageKeyOf({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      documentKey: publicId,
      versionNo: 1,
      fileName: input.fileName,
    });
    const stored = await this.deps.storage.put({
      key,
      body: input.body,
      contentType: input.mimeType,
    });

    try {
      const created = await withTransaction(this.deps.db, async (trx) => {
        const document = await this.deps.repository.createDocument(trx, {
          publicId,
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          sourceId: input.sourceId ?? null,
          title: input.title,
          mimeType: input.mimeType,
        });
        const version = await this.deps.repository.createVersion(trx, {
          publicId: createId(),
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          documentId: document.id,
          versionNo: 1,
          contentHash,
          size: input.body.byteLength,
          mimeType: input.mimeType,
          storageUri: stored.uri,
        });
        await this.deps.repository.createNode(trx, {
          publicId: createId(),
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          documentId: document.id,
          parentId: input.parentId,
          name: input.title,
          isDir: false,
        });
        await writeAuditLog(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          actorId: input.actorId,
          action: "document.upload",
          resourceType: "document",
          resourceId: document.id,
          after: { title: input.title, version_no: 1, content_hash: contentHash },
        });
        await this.appendEvent(trx, "document.uploaded", document, 1, {
          document_id: String(document.id),
          version_id: String(version.id),
          content_hash: contentHash,
        });
        return { document, version };
      });
      const runId = await this.enqueueParse(
        created.document,
        created.version,
        input.fileName,
        input.actorId,
      );
      return { ...created, created: true, runId };
    } catch (error) {
      // A concurrent first upload of the same name won the unique node index.
      if (uniqueViolation(error, "uk_document_nodes_namespace_parent_name")) {
        const raced = await this.deps.repository.findNodeByName(
          input.namespaceId,
          input.parentId,
          input.title,
        );
        if (raced?.documentId !== undefined && raced.documentId !== null) {
          const document = await this.deps.repository.findDocumentById(raced.documentId);
          if (document !== undefined) {
            return this.addVersionToDocument(document, input);
          }
        }
      }
      throw error;
    }
  }

  async addVersion(
    orgId: number,
    namespaceId: number,
    documentPublicId: string,
    input: VersionUpload,
  ): Promise<CreateDocumentResult> {
    await this.requireContentEnabled(namespaceId, input.mimeType, input.fileName);
    const document = await this.deps.repository.findDocumentAnyStatus(
      orgId,
      namespaceId,
      documentPublicId,
    );
    if (document === undefined) {
      throw NOT_FOUND();
    }
    return this.addVersionToDocument(document, input);
  }

  private async addVersionToDocument(
    document: Document,
    input: VersionUpload,
  ): Promise<CreateDocumentResult> {
    if (document.status !== "active") {
      throw CONFLICT("document_deleted");
    }
    const contentHash = sha256(input.body);
    const existing = await this.deps.repository.findVersionByHash(document.id, contentHash);
    if (existing !== undefined) {
      return { document, version: existing, created: false };
    }

    const versions = await this.deps.repository.listVersions(document.id);
    const versionNo = nextVersionNo(versions.map((version) => version.versionNo));
    const key = storageKeyOf({
      orgId: document.orgId,
      namespaceId: document.namespaceId,
      documentKey: document.publicId,
      versionNo,
      fileName: input.fileName,
    });
    const stored = await this.deps.storage.put({
      key,
      body: input.body,
      contentType: input.mimeType,
    });

    try {
      const created = await withTransaction(this.deps.db, async (trx) => {
        const version = await this.deps.repository.createVersion(trx, {
          publicId: createId(),
          orgId: document.orgId,
          namespaceId: document.namespaceId,
          documentId: document.id,
          versionNo,
          contentHash,
          size: input.body.byteLength,
          mimeType: input.mimeType,
          storageUri: stored.uri,
        });
        await writeAuditLog(trx, {
          orgId: document.orgId,
          namespaceId: document.namespaceId,
          actorId: input.actorId,
          action: "document.version_created",
          resourceType: "document",
          resourceId: document.id,
          after: { version_no: versionNo, content_hash: contentHash },
        });
        await this.appendEvent(trx, "document.version_created", document, versionNo, {
          document_id: String(document.id),
          version_id: String(version.id),
          version_no: versionNo,
        });
        return { document, version };
      });
      const runId = await this.enqueueParse(
        created.document,
        created.version,
        input.fileName,
        input.actorId,
      );
      return { ...created, created: true, runId };
    } catch (error) {
      if (uniqueViolation(error, "uk_document_versions_hash")) {
        const raced = await this.deps.repository.findVersionByHash(document.id, contentHash);
        if (raced !== undefined) {
          return { document, version: raced, created: false };
        }
      }
      throw error;
    }
  }

  async getByPublicId(orgId: number, publicId: string): Promise<Document> {
    const document = await this.deps.repository.findDocumentByPublicId(orgId, publicId);
    if (document === undefined || document.status !== "active") {
      throw NOT_FOUND();
    }
    return document;
  }

  /** Legacy adapters keep internal ids in `id_mappings` and resolve them here. */
  async getById(orgId: number, id: number): Promise<Document> {
    const document = await this.deps.repository.findDocumentById(id);
    if (document === undefined || document.orgId !== orgId || document.status !== "active") {
      throw NOT_FOUND();
    }
    return document;
  }

  /** Purge needs the row after soft delete; reads still use `getByPublicId`. */
  async getAnyStatusByPublicId(orgId: number, publicId: string): Promise<Document> {
    const document = await this.deps.repository.findDocumentByPublicId(orgId, publicId);
    if (document === undefined) {
      throw NOT_FOUND();
    }
    return document;
  }

  async documentPublicIdOf(id: number): Promise<string | null> {
    const document = await this.deps.repository.findDocumentById(id);
    return document?.publicId ?? null;
  }

  async parentPublicIdOf(node: DocumentNode): Promise<string | null> {
    if (node.parentId === null) {
      return null;
    }
    const parent = await this.deps.repository.findNodeById(node.parentId);
    return parent?.publicId ?? null;
  }

  async nodeByPublicId(orgId: number, publicId: string): Promise<DocumentNode> {
    const node = await this.deps.repository.findNodeByPublicId(orgId, publicId);
    if (node === undefined) {
      throw NOT_FOUND();
    }
    return node;
  }

  async resolveParentId(
    orgId: number,
    namespaceId: number,
    parentPublicId?: string | undefined,
  ): Promise<number | null> {
    if (parentPublicId === undefined || parentPublicId === "") {
      return null;
    }
    const parent = await this.deps.repository.findNode(orgId, namespaceId, parentPublicId);
    if (parent === undefined || !parent.isDir) {
      throw NOT_FOUND();
    }
    return parent.id;
  }

  /** Short-lived read URL for one version; the caller has already been authorized. */
  async previewUrl(
    orgId: number,
    publicId: string,
    versionNo: number,
    expiresSeconds: number,
  ): Promise<string> {
    const document = await this.getByPublicId(orgId, publicId);
    const version = await this.deps.repository.findVersionByNo(document.id, versionNo);
    if (version === undefined) {
      throw NOT_FOUND();
    }
    return this.deps.storage.signedUrl(
      this.deps.storage.keyOf(version.storageUri),
      expiresSeconds,
    );
  }

  /** Streams a figure block's persisted image asset through the authenticated API. */
  async versionBlockAsset(input: {
    orgId: number;
    publicId: string;
    versionNo: number;
    blockId: string;
  }): Promise<{ body: Buffer; mimeType: string; filename: string }> {
    const document = await this.getByPublicId(input.orgId, input.publicId);
    const version = await this.deps.repository.findVersionByNo(document.id, input.versionNo);
    if (version === undefined || version.irUri === "") {
      throw NOT_FOUND();
    }
    let ir: Record<string, unknown>;
    try {
      const raw = await this.deps.storage.get(this.deps.storage.keyOf(version.irUri));
      const parsed: unknown = JSON.parse(raw.toString("utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("ir");
      }
      ir = parsed as Record<string, unknown>;
    } catch {
      throw NOT_FOUND();
    }
    const blocks = Array.isArray(ir.blocks) ? ir.blocks : [];
    const block = blocks.find(
      (item): item is Record<string, unknown> =>
        typeof item === "object" &&
        item !== null &&
        !Array.isArray(item) &&
        (item as Record<string, unknown>).id === input.blockId,
    );
    if (block === undefined || block.type !== "figure") {
      throw NOT_FOUND();
    }
    const figure =
      typeof block.figure === "object" && block.figure !== null && !Array.isArray(block.figure)
        ? (block.figure as Record<string, unknown>)
        : {};
    const storageUri =
      typeof figure.storage_uri === "string" ? figure.storage_uri : "";
    let body: Buffer | undefined;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(storageUri)) {
      try {
        body = await this.deps.storage.get(this.deps.storage.keyOf(storageUri));
      } catch {
        body = undefined;
      }
    }
    // Existing standalone image documents may still point at the original file.
    if (body === undefined && version.mimeType.startsWith("image/")) {
      try {
        body = await this.deps.storage.get(this.deps.storage.keyOf(version.storageUri));
      } catch {
        body = undefined;
      }
    }
    if (body === undefined) {
      throw NOT_FOUND();
    }
    return {
      body,
      mimeType: mimeTypeOfAsset(storageUri, version.mimeType),
      filename: document.title || `block-${input.blockId}`,
    };
  }

  /** Streams an uploaded version's original bytes through the authenticated API. */
  async versionContent(
    orgId: number,
    publicId: string,
    versionNo: number,
  ): Promise<{ body: Buffer; mimeType: string; filename: string }> {
    const document = await this.getByPublicId(orgId, publicId);
    const version = await this.deps.repository.findVersionByNo(document.id, versionNo);
    if (version === undefined) {
      throw NOT_FOUND();
    }
    const body = await this.deps.storage.get(this.deps.storage.keyOf(version.storageUri));
    return {
      body,
      mimeType: version.mimeType || document.mimeType || "application/octet-stream",
      filename: document.title || `document-v${versionNo}`,
    };
  }

  async get(orgId: number, namespaceId: number, publicId: string): Promise<Document> {
    const document = await this.deps.repository.findDocumentAnyStatus(orgId, namespaceId, publicId);
    if (document === undefined || document.status !== "active") {
      throw NOT_FOUND();
    }
    return document;
  }

  async list(namespaceId: number, filter: ListDocumentsFilter): Promise<Document[]> {
    return this.deps.repository.listDocuments(namespaceId, filter);
  }

  async versions(orgId: number, namespaceId: number, publicId: string): Promise<DocumentVersion[]> {
    const document = await this.get(orgId, namespaceId, publicId);
    return this.deps.repository.listVersions(document.id);
  }

  /** Resets the current version and starts a new reparse run. */
  async reparse(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    publicId: string;
    idempotencyKey?: string;
  }): Promise<{ versionPublicId: string; runId: string }> {
    if (
      input.idempotencyKey !== undefined &&
      (input.idempotencyKey.trim() === "" || input.idempotencyKey.length > 128)
    ) {
      throw INVALID("invalid_idempotency_key");
    }
    const document = await this.get(input.orgId, input.namespaceId, input.publicId);
    const versions = await this.deps.repository.listVersions(document.id);
    // A version whose first parse failed has no current_version_id yet; allow
    // reparsing the newest uploaded version so a later parser/ASR fix can recover it.
    const version =
      document.currentVersionId === null
        ? versions[0]
        : versions.find((item) => item.id === document.currentVersionId) ?? versions[0];
    if (version === undefined) {
      throw CONFLICT("version_not_found");
    }
    const fileName = document.title === "" ? "document" : document.title;
    const started = await this.deps.pipelineStarter.start({
      origin: "reparse",
      ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      documentId: document.id,
      versionId: version.id,
      mimeType: version.mimeType,
      fileName,
      contentKind: contentKindOf(version.mimeType, fileName),
      actorId: input.actorId,
    });
    await withTransaction(this.deps.db, async (trx) => {
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "document.reparse",
        resourceType: "document",
        resourceId: document.id,
        after: {
          version_id: version.publicId,
          version_no: version.versionNo,
          run_id: started.runPublicId,
        },
      });
    });
    return {
      versionPublicId: version.publicId,
      runId: started.runPublicId,
    };
  }

  /** Index metrics written by the passage module after a version finishes indexing. */
  async recordIndexStats(input: {
    versionId: number;
    chunkCount: number;
    durationMs: number;
  }): Promise<void> {
    await this.deps.repository.setIndexStats(input.versionId, {
      chunkCount: input.chunkCount,
      durationMs: input.durationMs,
    });
  }

  /** Indexing progress is written by the passage module through this use case. */
  async setIndexStatus(input: {
    versionId: number;
    status: "indexing" | "indexed" | "failed";
    error?: string;
  }): Promise<void> {
    await this.deps.repository.setIndexStatus(
      input.versionId,
      input.status,
      input.error ?? "",
    );
  }

  /** Fenced pipeline publish: indexed + published_run_id inside the publish transaction. */
  async markPublishedInTransaction(
    trx: Trx,
    input: { versionId: number; runId: number },
  ): Promise<void> {
    await this.deps.repository.markPublished(trx, input);
  }

  async switchCurrent(
    orgId: number,
    namespaceId: number,
    actorId: number,
    documentPublicId: string,
    versionNo: number,
  ): Promise<{ document: Document; previousVersionId: number | null }> {
    const document = await this.get(orgId, namespaceId, documentPublicId);
    const version = await this.deps.repository.findVersionByNo(document.id, versionNo);
    if (version === undefined) {
      throw NOT_FOUND();
    }
    const directlySwitchable =
      version.indexStatus === "indexed" && version.status === "active";
    if (!directlySwitchable && version.id !== document.currentVersionId) {
      if (version.parseStatus !== "parsed" || version.status === "invalid") {
        throw CONFLICT("version_not_indexed");
      }
      if (this.deps.versionRestorer === undefined) {
        throw CONFLICT("version_not_indexed");
      }
      const previousVersionId = document.currentVersionId;
      await this.deps.versionRestorer.restore({ versionId: version.id, actorId });
      const refreshed =
        (await this.deps.repository.findDocumentById(document.id)) ?? document;
      return { document: refreshed, previousVersionId };
    }
    const { previousVersionId } = await this.switchCurrentVersion({
      orgId,
      namespaceId,
      actorId,
      documentId: document.id,
      versionId: version.id,
      embeddingProfileId: null,
    });
    return { document, previousVersionId };
  }

  /**
   * Points the document at an indexed version and emits `index.switched`.
   * Internal callers (indexing) use this directly; HTTP callers go via `switchCurrent`.
   */
  async switchCurrentVersion(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    documentId: number;
    versionId: number;
    embeddingProfileId: number | null;
    /** Set during rollback: the target version is already parsed and re-indexed. */
    allowSuperseded?: boolean;
    /** Extra audit row written in the same transaction (e.g. passage publish). */
    audit?: {
      action: string;
      reason?: string;
      after?: Record<string, unknown>;
    };
    /**
     * Runs inside the switch transaction before the switchable check; the
     * fenced passage publish validates run/generation and marks the version
     * indexed here. A thrown error rolls back the whole switch.
     */
    beforeSwitch?: (trx: Trx) => Promise<void>;
    /** Runs inside the switch transaction; a thrown error rolls back the switch. */
    onSwitched?: (
      trx: Trx,
      result: { previousVersionId: number | null },
    ) => Promise<void>;
  }): Promise<{ previousVersionId: number | null }> {
    const document = await this.deps.repository.findDocumentById(input.documentId);
    if (
      document === undefined ||
      document.orgId !== input.orgId ||
      document.namespaceId !== input.namespaceId
    ) {
      throw NOT_FOUND();
    }
    return withTransaction(this.deps.db, async (trx) => {
      if (input.beforeSwitch !== undefined) {
        await input.beforeSwitch(trx);
      }
      // Re-read on the transaction: beforeSwitch may have marked the version
      // indexed, and the switchable decision must see the live row.
      const version = await this.deps.repository.findVersionById(input.versionId, trx);
      if (version === undefined || version.documentId !== document.id) {
        throw NOT_FOUND();
      }
      const switchable =
        canSwitchCurrent(version) ||
        (input.allowSuperseded === true &&
          version.status === "superseded" &&
          version.parseStatus === "parsed" &&
          version.indexStatus === "indexed");
      if (!switchable) {
        throw CONFLICT("version_not_indexed");
      }
      const previous = await this.deps.repository.setCurrentVersion(
        trx,
        document.id,
        version.id,
      );
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "version.switch",
        resourceType: "document",
        resourceId: document.id,
        before: { current_version_id: previous.previousVersionId },
        after: { current_version_id: version.id },
      });
      if (input.audit !== undefined) {
        await writeAuditLog(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          actorId: input.actorId,
          action: input.audit.action,
          resourceType: "document",
          resourceId: document.id,
          before: { current_version_id: previous.previousVersionId },
          after: {
            current_version_id: version.id,
            ...(input.audit.reason === undefined ? {} : { reason: input.audit.reason }),
            ...(input.audit.after ?? {}),
          },
          ...(input.audit.reason === undefined
            ? {}
            : { decision: { reason: input.audit.reason } }),
        });
      }
      await this.appendEvent(trx, "index.switched", document, version.versionNo, {
        document_id: String(document.id),
        from_version_id:
          previous.previousVersionId === null ? null : String(previous.previousVersionId),
        to_version_id: String(version.id),
        embedding_profile_id:
          input.embeddingProfileId === null ? null : String(input.embeddingProfileId),
      });
      if (input.onSwitched !== undefined) {
        await input.onSwitched(trx, previous);
      }
      return previous;
    });
  }

  async softDelete(
    orgId: number,
    namespaceId: number,
    actorId: number,
    publicId: string,
  ): Promise<void> {
    const document = await this.deps.repository.findDocumentAnyStatus(orgId, namespaceId, publicId);
    if (document === undefined) {
      throw NOT_FOUND();
    }
    if (document.status === "deleted") {
      return;
    }
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.markDeleted(trx, document.id, this.now());
      const invalidated = await this.deps.repository.invalidateEvidences(trx, document.id);
      await writeAuditLog(trx, {
        orgId,
        namespaceId,
        actorId,
        action: "document.delete",
        resourceType: "document",
        resourceId: document.id,
        before: { status: "active" },
        after: { status: "deleted", invalidated_evidences: invalidated },
      });
      await this.appendEvent(trx, "document.deleted", document, 0, {
        document_id: String(document.id),
      });
    });
  }

  async purge(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    publicId: string;
    reason?: string;
    force?: boolean;
  }): Promise<void> {
    const document = await this.deps.repository.findDocumentAnyStatus(
      input.orgId,
      input.namespaceId,
      input.publicId,
    );
    if (document === undefined) {
      throw NOT_FOUND();
    }
    if (document.status !== "deleted") {
      throw CONFLICT("document_not_deleted");
    }
    const reason = input.reason?.trim() ?? "";
    if (input.force === true && reason === "") {
      throw INVALID("reason_required");
    }
    if (input.force !== true && !isPurgeable(document.deletedAt, this.now())) {
      throw CONFLICT("purge_too_soon");
    }
    const storageUris = await this.deps.repository.storageUris(document.id);
    await withTransaction(this.deps.db, async (trx) => {
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "document.purge",
        resourceType: "document",
        resourceId: document.id,
        before: { status: "deleted", storage_uris: storageUris, force: input.force === true },
        after: { status: "purged", reason },
      });
      await this.deps.excel?.purgeDocument(trx, document.id);
      await this.deps.repository.purge(trx, document.id);
      await this.appendEvent(trx, "document.purged", document, 0, {
        document_id: String(document.id),
        reason: reason === "" ? "retention_expired" : reason,
      });
    });
  }

  async tree(
    orgId: number,
    namespaceId: number,
    parentPublicId?: string,
  ): Promise<DocumentTreeNode[]> {
    let parentId: number | null = null;
    if (parentPublicId !== undefined && parentPublicId !== "") {
      const parent = await this.deps.repository.findNode(orgId, namespaceId, parentPublicId);
      if (parent === undefined || !parent.isDir) {
        throw NOT_FOUND();
      }
      parentId = parent.id;
    }
    return this.deps.repository.tree(namespaceId, parentId);
  }

  async createNode(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    parentPublicId?: string;
    name: string;
    isDir: boolean;
    sort?: number;
  }): Promise<DocumentNode> {
    let parentId: number | null = null;
    if (input.parentPublicId !== undefined && input.parentPublicId !== "") {
      const parent = await this.deps.repository.findNode(
        input.orgId,
        input.namespaceId,
        input.parentPublicId,
      );
      if (parent === undefined || !parent.isDir) {
        throw NOT_FOUND();
      }
      parentId = parent.id;
    }
    try {
      return await withTransaction(this.deps.db, async (trx) => {
        const node = await this.deps.repository.createNode(trx, {
          publicId: createId(),
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          documentId: null,
          parentId,
          name: input.name,
          isDir: input.isDir,
          ...(input.sort === undefined ? {} : { sort: input.sort }),
        });
        await writeAuditLog(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          actorId: input.actorId,
          action: "node.create",
          resourceType: "document_node",
          resourceId: node.id,
          after: { name: input.name, is_dir: input.isDir },
        });
        return node;
      });
    } catch (error) {
      if (uniqueViolation(error, "uk_document_nodes_namespace_parent_name")) {
        throw CONFLICT("node_name_taken");
      }
      throw error;
    }
  }

  async renameNode(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    publicId: string;
    name: string;
  }): Promise<DocumentNode> {
    const node = await this.deps.repository.findNode(input.orgId, input.namespaceId, input.publicId);
    if (node === undefined) {
      throw NOT_FOUND();
    }
    try {
      return await withTransaction(this.deps.db, async (trx) => {
        const updated = await this.deps.repository.renameNode(trx, node.id, input.name);
        await writeAuditLog(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          actorId: input.actorId,
          action: "node.rename",
          resourceType: "document_node",
          resourceId: node.id,
          before: { name: node.name },
          after: { name: input.name },
        });
        return updated;
      });
    } catch (error) {
      if (uniqueViolation(error, "uk_document_nodes_namespace_parent_name")) {
        throw CONFLICT("node_name_taken");
      }
      throw error;
    }
  }

  async moveNode(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    publicId: string;
    parentPublicId?: string | null;
  }): Promise<DocumentNode> {
    const node = await this.deps.repository.findNode(input.orgId, input.namespaceId, input.publicId);
    if (node === undefined) {
      throw NOT_FOUND();
    }
    let parentId: number | null = null;
    if (input.parentPublicId !== undefined && input.parentPublicId !== null) {
      const parent = await this.deps.repository.findNode(
        input.orgId,
        input.namespaceId,
        input.parentPublicId,
      );
      if (parent === undefined || !parent.isDir) {
        throw NOT_FOUND();
      }
      parentId = parent.id;
      if (
        parentId === node.id ||
        (await this.deps.repository.isDescendant(input.namespaceId, node.id, parentId))
      ) {
        throw CONFLICT("node_cycle");
      }
    }
    try {
      return await withTransaction(this.deps.db, async (trx) => {
        const updated = await this.deps.repository.moveNode(trx, node.id, parentId);
        await writeAuditLog(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          actorId: input.actorId,
          action: "node.move",
          resourceType: "document_node",
          resourceId: node.id,
          before: { parent_id: node.parentId },
          after: { parent_id: parentId },
        });
        return updated;
      });
    } catch (error) {
      if (uniqueViolation(error, "uk_document_nodes_namespace_parent_name")) {
        throw CONFLICT("node_name_taken");
      }
      throw error;
    }
  }

  async deleteNode(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    publicId: string;
  }): Promise<void> {
    const node = await this.deps.repository.findNode(input.orgId, input.namespaceId, input.publicId);
    if (node === undefined) {
      throw NOT_FOUND();
    }
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.deleteNode(trx, node.id, this.now());
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "node.delete",
        resourceType: "document_node",
        resourceId: node.id,
        before: { name: node.name, is_dir: node.isDir },
        after: { status: "deleted" },
      });
    });
  }

  private async enqueueParse(
    document: Document,
    version: DocumentVersion,
    fileName: string,
    actorId: number,
  ): Promise<string> {
    const started = await this.deps.pipelineStarter.start({
      origin: "initial",
      idempotencyKey: "initial",
      orgId: document.orgId,
      namespaceId: document.namespaceId,
      documentId: document.id,
      versionId: version.id,
      mimeType: version.mimeType,
      fileName,
      contentKind: contentKindOf(version.mimeType, fileName),
      actorId,
    });
    return started.runPublicId;
  }

  private async appendEvent(
    trx: Parameters<DocumentServiceDeps["outbox"]["append"]>[0],
    eventType: EventType,
    document: Document,
    aggregateVersion: number,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: "document",
      aggregate_id: String(document.id),
      aggregate_version: aggregateVersion,
      org_id: String(document.orgId),
      namespace_id: String(document.namespaceId),
      occurred_at: this.now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload,
    };
    await this.deps.outbox.append(trx, event);
  }
}

function contentKindOf(mimeType: string, fileName: string): "text" | "excel" {
  const mime = mimeType.split(";")[0]!.trim().toLowerCase();
  if (
    mime === "text/csv" ||
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "excel";
  }
  const extension = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  return extension === "csv" || extension === "xlsx" ? "excel" : "text";
}

function sha256(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

function uniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const record = error as Record<string, unknown>;
  return record.code === "23505" && record.constraint === constraint;
}

function mimeTypeOfAsset(storageUri: string, fallback: string): string {
  const lower = storageUri.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (lower.endsWith(".tif") || lower.endsWith(".tiff")) return "image/tiff";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return fallback.startsWith("image/") ? fallback : "image/jpeg";
}
