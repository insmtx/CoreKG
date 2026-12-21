import { createHash } from "node:crypto";
import {
  AppError,
  createId,
  getRequestContext,
  PostgresOutboxWriter,
  withTransaction,
  writeAuditLog,
  type ByteRange,
  type Db,
  type ObjectStream,
  type OutboxWriter,
  type StreamingObjectStoragePort,
} from "@corekg/framework";
import type { EventEnvelope, EventType } from "@corekg/contracts";
import { SENSITIVITY_LEVELS, type SensitivityLevel } from "@corekg/permission";
import type { CatalogAsset, CatalogServicePort } from "@corekg/catalog";
import {
  derivativeObjectKey,
  fileObjectKey,
  isDerivativeKind,
  isMediaKind,
  OWNER_KINDS,
  type MediaDerivative,
  type OwnerKind,
  type PutFileInput,
  type StorageFile,
  type StoredDerivative,
  type StoredFile,
} from "../domain/storage.js";
import type {
  GetFileInput,
  FileRepository,
  ListFilesInput,
  RegisterBundleInput,
  RegisterDerivativeInput,
  Trx,
  PluginStoragePrincipal,
} from "./ports.js";
import { assertPluginPrincipal, type PluginQuotaService } from "./plugin-quota-service.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const NOT_FOUND = (): AppError =>
  new AppError("storage_file_not_found", 404, "storage_file_not_found");
const QUOTA_EXCEEDED = (status: number): AppError =>
  new AppError("plugin_quota_exceeded", status, "plugin_quota_exceeded");

/** Whitelist for path segments the server embeds into object keys. */
const SAFE_SEGMENT = /^[A-Za-z0-9._:-]{1,128}$/;

export interface FileServiceDeps {
  db: Db;
  repository: FileRepository;
  storage: StreamingObjectStoragePort;
  /** Optional; registerBundle throws catalog_not_configured without it. */
  catalog?: CatalogServicePort;
  /** Enables plugin upload quota enforcement; missing surfaces as internal_error. */
  pluginQuota?: PluginQuotaService;
  outbox?: OutboxWriter;
  now?: () => Date;
}

/** Input for putTableSnapshot; owner/purpose are fixed to the query-snapshot scope. */
export interface PutTableSnapshotInput {
  orgId: number;
  namespaceId: number;
  ownerKey: "query";
  purpose: "saved_result";
  filename: string;
  columns: string[];
  rows: Array<Array<string | null>>;
  sensitivity?: SensitivityLevel;
  createdBy: number;
}

export class FileService {
  private readonly repository: FileRepository;
  private readonly storage: StreamingObjectStoragePort;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: FileServiceDeps) {
    this.repository = deps.repository;
    this.storage = deps.storage;
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  /**
   * Streams the body to a server-generated object key first, then writes the
   * row + audit + event in one transaction. A failed DB write deletes the
   * object again (compensation); a failed object write never reaches the DB.
   */
  async putFile(input: PutFileInput): Promise<StorageFile> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    const ownerKind = ownerKindOf(input.ownerKind);
    const ownerKey = safeSegment(input.ownerKey, "ownerKey");
    const purpose = safeSegment(input.purpose, "purpose");
    if (!isMediaKind(input.mediaKind)) {
      throw INVALID(`unknown media_kind: ${input.mediaKind}`);
    }
    if (typeof input.filename !== "string" || input.filename.length === 0) {
      throw INVALID("filename is required");
    }
    if (typeof input.contentType !== "string" || input.contentType.length === 0) {
      throw INVALID("contentType is required");
    }
    const sensitivity = input.sensitivity ?? "internal";
    if (!isSensitivityLevel(sensitivity)) {
      throw INVALID(`unknown sensitivity: ${sensitivity}`);
    }
    const retentionClass =
      input.retentionClass ?? (ownerKind === "plugin" ? "plugin_file" : "generic_file");

    const publicId = createId();
    const key = fileObjectKey({
      orgId,
      namespaceId,
      ownerKind,
      ownerKey,
      purpose,
      publicId,
      ext: extensionOf(input.filename),
    });
    const stats = { size: 0, sha256: "" };
    const { uri } = await this.storage.putStream({
      key,
      body: countingBody(input.body, stats),
      contentType: input.contentType,
    });

    try {
      const row = await withTransaction(this.deps.db, async (trx) => {
        if (ownerKind === "plugin" && this.deps.pluginQuota !== undefined) {
          await this.deps.pluginQuota.lockFileUpload(trx, { orgId, namespaceId, pluginKey: ownerKey });
          await this.deps.pluginQuota.assertFileUpload(
            { orgId, namespaceId, pluginKey: ownerKey, sizeBytes: stats.size },
            trx,
          );
        }
        const inserted = await this.repository.insertFile(trx, {
          publicId,
          orgId,
          namespaceId,
          ownerKind,
          ownerKey,
          purpose,
          filename: input.filename,
          mimeType: input.contentType,
          mediaKind: input.mediaKind,
          sizeBytes: stats.size,
          sha256: stats.sha256,
          storageUri: uri,
          sensitivity,
          metadata: { schema_version: 1 },
          retentionClass,
          expiresAt: null,
          createdBy: input.createdBy ?? 0,
        });
        await writeAuditLog(trx, {
          orgId,
          namespaceId,
          actorId: input.createdBy ?? 0,
          action: "storage.file.created",
          resourceType: "storage_file",
          resourceId: inserted.id,
          after: {
            public_id: inserted.publicId,
            owner_kind: ownerKind,
            owner_key: ownerKey,
            purpose,
            media_kind: input.mediaKind,
            size_bytes: inserted.sizeBytes,
            sha256: inserted.sha256,
            sensitivity,
            retention_class: retentionClass,
          },
        });
        await this.append(trx, "storage.file.created", {
          aggregateType: "storage_file",
          aggregateId: inserted.id,
          aggregateVersion: 1,
          orgId,
          namespaceId,
          payload: {
            file_public_id: inserted.publicId,
            owner_kind: ownerKind,
            owner_key: ownerKey,
            purpose,
            media_kind: input.mediaKind,
            size_bytes: inserted.sizeBytes,
            sha256: inserted.sha256,
          },
        });
        return inserted;
      });
      return toPublicFile(row);
    } catch (error) {
      // Compensate: drop the orphan object, then surface the original failure.
      await this.storage.delete(key).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Query-result table snapshot (design §6.4): serializes {columns, rows} as
   * JSON and stores it via putFile, so audit/outbox carry metadata only and
   * row content lives exclusively in the object. Returns the internal id for
   * the query_saved_results FK plus the publicId for later download.
   */
  async putTableSnapshot(input: PutTableSnapshotInput): Promise<{ fileId: number; filePublicId: string }> {
    const row = await this.putFile({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      ownerKind: "platform",
      ownerKey: input.ownerKey,
      purpose: input.purpose,
      filename: input.filename,
      contentType: "application/json",
      mediaKind: "table",
      body: Buffer.from(JSON.stringify({ columns: input.columns, rows: input.rows }), "utf8"),
      ...(input.sensitivity === undefined ? {} : { sensitivity: input.sensitivity }),
      retentionClass: "saved_query_result",
      createdBy: input.createdBy,
    });
    return { fileId: row.id, filePublicId: row.publicId };
  }

  /**
   * Compensation path for a failed save: best-effort object delete, then a
   * hard row delete so no active snapshot survives (no audit/outbox here; the
   * create-side events belong to the aborted business transaction).
   */
  async discardTableSnapshot(input: { orgId: number; namespaceId: number; filePublicId: string }): Promise<void> {
    const row = await this.repository.findScoped(this.deps.db, {
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      publicId: input.filePublicId,
      ownerKind: "platform",
      ownerKey: "query",
    });
    if (row === null || row.status !== "active" || row.purpose !== "saved_result") return;
    // Object removal is best-effort; the row must not stay active regardless.
    await this.storage.delete(this.storage.keyOf(row.storageUri)).catch(() => undefined);
    await withTransaction(this.deps.db, (trx) => this.repository.deleteFile(trx, row.id));
  }

  async listFiles(input: ListFilesInput): Promise<StorageFile[]> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    if (input.sensitivityLevels.some((level) => !isSensitivityLevel(level))) {
      throw INVALID("unknown sensitivity level in filter");
    }
    if (
      input.filename !== undefined &&
      (typeof input.filename !== "string" || input.filename === "" || input.filename.length > 512)
    ) {
      throw INVALID("filename must be a non-empty string of at most 512 characters");
    }
    if (input.mediaKind !== undefined && !isMediaKind(input.mediaKind)) {
      throw INVALID(`unknown media_kind: ${input.mediaKind}`);
    }
    if (!Number.isInteger(input.limit) || input.limit <= 0 || input.offset < 0) {
      throw INVALID("limit must be positive and offset non-negative");
    }
    const rows = await this.repository.listActive(this.deps.db, {
      ...input,
      orgId,
      namespaceId,
      ...(input.ownerKind === undefined ? {} : { ownerKind: ownerKindOf(input.ownerKind) }),
      ...(input.ownerKey === undefined ? {} : { ownerKey: safeSegment(input.ownerKey, "ownerKey") }),
    });
    return rows.map(toPublicFile);
  }

  async getFile(input: GetFileInput): Promise<StorageFile> {
    const row = await this.findActive(input);
    return toPublicFile(row);
  }

  /** Ranged streaming download; deleted/expired files are 404, no uri is returned. */
  async open(input: GetFileInput, range?: ByteRange): Promise<ObjectStream> {
    const row = await this.findActive(input);
    return this.storage.open(this.storage.keyOf(row.storageUri), range);
  }

  /** Active derivatives of one file; the route gates on the file's sensitivity first. */
  async listDerivatives(input: GetFileInput): Promise<MediaDerivative[]> {
    const row = await this.findActive(input);
    const derivatives = await this.repository.listDerivatives(this.deps.db, row.id);
    return derivatives.map((derivative) => toPublicDerivative(derivative, row));
  }

  async signedUrl(input: GetFileInput, expiresSeconds: number): Promise<string> {
    const row = await this.findActive(input);
    return this.storage.signedUrl(this.storage.keyOf(row.storageUri), expiresSeconds);
  }

  /** Soft delete only; physical object removal belongs to the cleanup task. */
  async softDelete(input: GetFileInput): Promise<void> {
    await withTransaction(this.deps.db, async (trx) => {
      const row = await this.repository.findScoped(trx, input);
      if (row === null) throw NOT_FOUND();
      if (row.status !== "active") return;
      await this.repository.markDeleted(trx, row.id);
      await writeAuditLog(trx, {
        orgId: row.orgId,
        namespaceId: row.namespaceId,
        action: "storage.file.deleted",
        resourceType: "storage_file",
        resourceId: row.id,
        before: { public_id: row.publicId, status: row.status },
        after: { public_id: row.publicId, status: "deleted" },
      });
      await this.append(trx, "storage.file.deleted", {
        aggregateType: "storage_file",
        aggregateId: row.id,
        aggregateVersion: 2,
        orgId: row.orgId,
        namespaceId: row.namespaceId,
        payload: { file_public_id: row.publicId },
      });
    });
  }

  async registerDerivative(input: RegisterDerivativeInput): Promise<MediaDerivative> {
    const orgId = positiveInt(input.orgId, "orgId");
    if (!isDerivativeKind(input.derivativeKind)) {
      throw INVALID(`unknown derivative_kind: ${input.derivativeKind}`);
    }
    if (typeof input.mimeType !== "string" || input.mimeType.length === 0) {
      throw INVALID("mimeType is required");
    }
    const file = await this.findActive({
      orgId,
      namespaceId: nonNegativeInt(input.namespaceId, "namespaceId"),
      publicId: input.filePublicId,
    });
    const publicId = createId();
    const key = derivativeObjectKey({
      orgId,
      namespaceId: file.namespaceId,
      ownerKind: file.ownerKind,
      ownerKey: file.ownerKey,
      purpose: file.purpose,
      filePublicId: file.publicId,
      derivativeKind: input.derivativeKind,
      publicId,
    });
    const stats = { size: 0, sha256: "" };
    const { uri } = await this.storage.putStream({
      key,
      body: countingBody(input.body, stats),
      contentType: input.mimeType,
    });

    try {
      const row = await withTransaction(this.deps.db, async (trx) => {
        const inserted = await this.repository.insertDerivative(trx, {
          publicId,
          orgId,
          namespaceId: file.namespaceId,
          fileId: file.id,
          derivativeKind: input.derivativeKind,
          storageUri: uri,
          mimeType: input.mimeType,
          sizeBytes: stats.size,
          metadata: { schema_version: 1, ...(input.metadata ?? {}) },
        });
        await writeAuditLog(trx, {
          orgId,
          namespaceId: file.namespaceId,
          actorId: input.createdBy ?? 0,
          action: "storage.derivative.created",
          resourceType: "media_derivative",
          resourceId: inserted.id,
          after: {
            public_id: inserted.publicId,
            file_public_id: file.publicId,
            derivative_kind: inserted.derivativeKind,
            size_bytes: inserted.sizeBytes,
          },
        });
        await this.append(trx, "storage.derivative.created", {
          aggregateType: "media_derivative",
          aggregateId: inserted.id,
          aggregateVersion: 1,
          orgId,
          namespaceId: file.namespaceId,
          payload: {
            derivative_public_id: inserted.publicId,
            file_public_id: file.publicId,
            derivative_kind: inserted.derivativeKind,
          },
        });
        return inserted;
      });
      return toPublicDerivative(row, file);
    } catch (error) {
      await this.storage.delete(key).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Bundles existing files into one catalog asset. Sensitivity defaults to the
   * highest level among the source files (design: 目录保存结果继承来源最高级别).
   */
  async registerBundle(input: RegisterBundleInput): Promise<CatalogAsset> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    const catalog = this.deps.catalog;
    if (catalog === undefined) {
      throw new AppError("catalog_not_configured", 503, "registerBundle requires a catalog port");
    }
    const ids = [...new Set(input.filePublicIds)];
    if (ids.length === 0 || !nonEmpty(input.displayName)) {
      throw INVALID("file_public_ids and displayName are required");
    }
    const files = await this.repository.findActiveByPublicIds(this.deps.db, orgId, namespaceId, ids);
    if (files.length !== ids.length) throw INVALID("bundle_file_not_found");
    const sensitivity = input.sensitivity ?? highestSensitivity(files);
    return catalog.registerAsset({
      orgId,
      namespaceId,
      assetType: "file_bundle",
      ownerModule: "storage",
      ownerKey: createId(),
      displayName: input.displayName,
      sensitivity,
      retentionClass: "generic_file",
      metadata: { schema_version: 1, file_public_ids: ids },
      createdBy: input.createdBy,
    });
  }

  /**
   * Plugin upload: enforces the plugin byte quota up front (413), wraps the body
   * so a stream that exceeds remaining bytes fails before any object is written,
   * then reuses putFile, which rechecks inside the insert transaction.
   */
  async putPluginFile(
    principal: PluginStoragePrincipal,
    input: {
      filename: string;
      contentType: string;
      mediaKind: string;
      body: AsyncIterable<Uint8Array> | Buffer;
      purpose?: string;
      sensitivity?: SensitivityLevel;
      retentionClass?: string;
    },
  ): Promise<StorageFile> {
    const ids = assertPluginPrincipal(principal);
    const quota = this.deps.pluginQuota;
    if (quota === undefined) {
      throw new AppError("internal_error", 500, "plugin_quota_not_configured");
    }
    if (!isMediaKind(input.mediaKind)) throw INVALID(`unknown media_kind: ${input.mediaKind}`);
    if (typeof input.filename !== "string" || input.filename.length === 0) {
      throw INVALID("filename is required");
    }
    if (typeof input.contentType !== "string" || input.contentType.length === 0) {
      throw INVALID("contentType is required");
    }
    const { remainingBytes } = await quota.remainingFileBytes(ids);
    if (remainingBytes <= 0) throw QUOTA_EXCEEDED(413);
    return this.putFile({
      orgId: ids.orgId,
      namespaceId: ids.namespaceId,
      ownerKind: "plugin",
      ownerKey: ids.pluginKey,
      purpose: input.purpose ?? "plugin",
      filename: input.filename,
      contentType: input.contentType,
      mediaKind: input.mediaKind,
      body: limitingBody(input.body, remainingBytes),
      ...(input.sensitivity === undefined ? {} : { sensitivity: input.sensitivity }),
      ...(input.retentionClass === undefined ? {} : { retentionClass: input.retentionClass }),
      createdBy: 0,
    });
  }

  /** Own plugin files only; every read is namespace + owner_key scoped in SQL. */
  async listPluginFiles(
    principal: PluginStoragePrincipal,
    filter: { limit?: number; offset?: number } = {},
  ): Promise<StorageFile[]> {
    const ids = assertPluginPrincipal(principal);
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw INVALID("limit must be 1..200");
    if (!Number.isInteger(offset) || offset < 0) throw INVALID("offset must be non-negative");
    const rows = await this.repository.listActive(this.deps.db, {
      orgId: ids.orgId,
      namespaceId: ids.namespaceId,
      ownerKind: "plugin",
      ownerKey: ids.pluginKey,
      sensitivityLevels: [...SENSITIVITY_LEVELS],
      restrictedAllowIds: [],
      limit,
      offset,
    });
    return rows.map(toPublicFile);
  }

  /** Metadata-only scoped read (HEAD-like); same denial audit as openPluginFile. */
  async getPluginFile(principal: PluginStoragePrincipal, publicId: string): Promise<StorageFile> {
    const row = await this.findActivePluginFile(principal, publicId);
    return toPublicFile(row);
  }

  async openPluginFile(principal: PluginStoragePrincipal, publicId: string, range?: ByteRange): Promise<ObjectStream> {
    const row = await this.findActivePluginFile(principal, publicId);
    return this.storage.open(this.storage.keyOf(row.storageUri), range);
  }

  /** Active plugin-owned row or a 404 with denial audit; shared by read paths. */
  private async findActivePluginFile(
    principal: PluginStoragePrincipal,
    publicId: string,
  ): Promise<StoredFile> {
    const ids = assertPluginPrincipal(principal);
    const row = await this.repository.findScoped(this.deps.db, {
      orgId: ids.orgId,
      namespaceId: ids.namespaceId,
      publicId,
      ownerKind: "plugin",
      ownerKey: ids.pluginKey,
    });
    if (row === null || row.status !== "active") {
      await this.recordPluginDenied(principal, ids, "not_found", { file_public_id: publicId });
      throw NOT_FOUND();
    }
    return row;
  }

  async deletePluginFile(principal: PluginStoragePrincipal, publicId: string): Promise<void> {
    const ids = assertPluginPrincipal(principal);
    try {
      await this.softDelete({
        orgId: ids.orgId,
        namespaceId: ids.namespaceId,
        publicId,
        ownerKind: "plugin",
        ownerKey: ids.pluginKey,
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "storage_file_not_found") {
        await this.recordPluginDenied(principal, ids, "not_found", { file_public_id: publicId });
      }
      throw error;
    }
  }

  /** Standalone denial audit; neutral auth_ref avoids the framework token redactor. */
  private async recordPluginDenied(
    principal: PluginStoragePrincipal,
    ids: { orgId: number; namespaceId: number; pluginKey: string },
    reason: string,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await withTransaction(this.deps.db, (trx) =>
      writeAuditLog(trx, {
        orgId: ids.orgId,
        namespaceId: ids.namespaceId,
        actorId: null,
        action: "plugin.runtime.denied",
        resourceType: "plugin_runtime",
        after: { plugin_key: ids.pluginKey, auth_ref: principal.tokenId ?? null, reason, ...extra },
      }),
    );
  }

  private async findActive(input: GetFileInput): Promise<StoredFile> {
    const orgId = positiveInt(input.orgId, "orgId");
    const namespaceId = nonNegativeInt(input.namespaceId, "namespaceId");
    const row = await this.repository.findScoped(this.deps.db, {
      orgId,
      namespaceId,
      publicId: input.publicId,
      ...(input.ownerKind === undefined ? {} : { ownerKind: ownerKindOf(input.ownerKind) }),
      ...(input.ownerKey === undefined ? {} : { ownerKey: safeSegment(input.ownerKey, "ownerKey") }),
    });
    if (row === null || row.status !== "active") throw NOT_FOUND();
    return row;
  }

  private async append(
    trx: Trx,
    eventType: EventType,
    fields: {
      aggregateType: string;
      aggregateId: number;
      aggregateVersion: number;
      orgId: number;
      namespaceId: number;
      payload: Record<string, unknown>;
    },
  ): Promise<void> {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: fields.aggregateType,
      aggregate_id: String(fields.aggregateId),
      aggregate_version: fields.aggregateVersion,
      org_id: String(fields.orgId),
      namespace_id: String(fields.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: fields.payload,
    };
    await this.outbox.append(trx, event);
  }
}

/**
 * Re-emits the source body but aborts once cumulative bytes exceed `limit`, so
 * putStream throws mid-stream and LocalObjectStorage removes the temp object.
 */
function limitingBody(
  body: AsyncIterable<Uint8Array> | Buffer,
  limit: number,
): AsyncIterable<Uint8Array> {
  let total = 0;
  async function* chunks(): AsyncGenerator<Uint8Array> {
    if (Buffer.isBuffer(body)) {
      total += body.byteLength;
      if (total > limit) throw QUOTA_EXCEEDED(413);
      yield new Uint8Array(body);
      return;
    }
    for await (const chunk of body) {
      total += chunk.byteLength;
      if (total > limit) throw QUOTA_EXCEEDED(413);
      yield chunk;
    }
  }
  return chunks();
}

/**
 * Streams while accumulating sha256/size into `stats`; putStream consumes the
 * iterable fully before it resolves, so the stats are valid afterwards.
 */
function countingBody(
  body: AsyncIterable<Uint8Array> | Buffer,
  stats: { size: number; sha256: string },
): AsyncIterable<Uint8Array> {
  const hash = createHash("sha256");
  async function* chunks(): AsyncGenerator<Uint8Array> {
    if (Buffer.isBuffer(body)) {
      hash.update(body);
      stats.size += body.byteLength;
      yield new Uint8Array(body);
    } else {
      for await (const chunk of body) {
        hash.update(chunk);
        stats.size += chunk.byteLength;
        yield chunk;
      }
    }
    stats.sha256 = hash.digest("hex");
  }
  return chunks();
}

/** Explicit field mapping: the public shape cannot drift toward including storageUri. */
function toPublicFile(row: StoredFile): StorageFile {
  return {
    id: row.id,
    publicId: row.publicId,
    orgId: row.orgId,
    namespaceId: row.namespaceId,
    ownerKind: row.ownerKind,
    ownerKey: row.ownerKey,
    purpose: row.purpose,
    filename: row.filename,
    mimeType: row.mimeType,
    mediaKind: row.mediaKind,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    sensitivity: row.sensitivity,
    metadata: row.metadata,
    retentionClass: row.retentionClass,
    expiresAt: row.expiresAt,
    status: row.status,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPublicDerivative(row: StoredDerivative, file: StoredFile): MediaDerivative {
  return {
    id: row.id,
    publicId: row.publicId,
    orgId: row.orgId,
    namespaceId: row.namespaceId,
    filePublicId: file.publicId,
    derivativeKind: row.derivativeKind,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sensitivity: file.sensitivity,
    metadata: row.metadata,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function highestSensitivity(files: StoredFile[]): SensitivityLevel {
  let best: number = 0;
  for (const file of files) {
    best = Math.max(best, SENSITIVITY_LEVELS.indexOf(file.sensitivity));
  }
  return SENSITIVITY_LEVELS[best] ?? "internal";
}

function isSensitivityLevel(value: string): value is SensitivityLevel {
  return (SENSITIVITY_LEVELS as readonly string[]).includes(value);
}

function ownerKindOf(value: string): OwnerKind {
  if (!(OWNER_KINDS as readonly string[]).includes(value)) {
    throw INVALID(`unknown owner_kind: ${value}`);
  }
  return value as OwnerKind;
}

function safeSegment(value: string, field: string): string {
  if (typeof value !== "string" || !SAFE_SEGMENT.test(value) || value.includes("..")) {
    throw INVALID(`${field} contains unsafe characters`);
  }
  return value;
}

function extensionOf(filename: string): string {
  const match = /\.([A-Za-z0-9]{1,16})$/.exec(filename);
  return match === null ? "" : `.${match[1]!.toLowerCase()}`;
}

function nonEmpty(value: string): boolean {
  return typeof value === "string" && value.length > 0;
}

function positiveInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0) throw INVALID(`${field} must be a positive integer`);
  return value;
}

function nonNegativeInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) throw INVALID(`${field} must be a non-negative integer`);
  return value;
}
