import { createHash } from "node:crypto";
import {
  AppError,
  createId,
  withTransaction,
  writeAuditLog,
  type Db,
  type ObjectStoragePort,
} from "@corekg/framework";
import {
  assertUploadAllowed,
  UploadRejected,
  uploadStorageKey,
  type UploadKind,
  type UploadRecord,
} from "../domain/upload.js";
import type { UploadRepository } from "./ports.js";

export interface CreateUploadInput {
  orgId: number;
  namespaceId?: number;
  /** @deprecated use namespaceId */
  spaceId?: number;
  actorId: number;
  kind: UploadKind;
  purpose: string;
  fileName: string;
  mimeType: string;
  body: Buffer;
}

export interface UploadServiceDeps {
  db: Db;
  storage: ObjectStoragePort;
  repository: UploadRepository;
}

const NOT_FOUND = (): AppError => new AppError("not_found", 404, "upload_not_found");

export class UploadService {
  constructor(private readonly deps: UploadServiceDeps) {}

  async create(input: CreateUploadInput): Promise<UploadRecord> {
    const namespaceId = input.namespaceId ?? input.spaceId ?? 0;
    try {
      assertUploadAllowed({
        kind: input.kind,
        fileName: input.fileName,
        size: input.body.byteLength,
      });
    } catch (error) {
      if (error instanceof UploadRejected) {
        throw new AppError("invalid_argument", 400, error.reason);
      }
      throw error;
    }
    const publicId = createId();
    const stored = await this.deps.storage.put({
      key: uploadStorageKey({
        orgId: input.orgId,
        kind: input.kind,
        publicId,
        fileName: input.fileName,
      }),
      body: input.body,
      contentType: input.mimeType,
    });

    return withTransaction(this.deps.db, async (trx) => {
      const record = await this.deps.repository.insert(trx, {
        publicId,
        orgId: input.orgId,
        namespaceId,
        kind: input.kind,
        purpose: input.purpose,
        filename: input.fileName,
        mimeType: input.mimeType,
        size: input.body.byteLength,
        contentHash: createHash("sha256").update(input.body).digest("hex"),
        storageUri: stored.uri,
        createdBy: input.actorId,
      });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId,
        actorId: input.actorId,
        action: "upload.created",
        resourceType: "upload",
        resourceId: record.id,
        after: { publicId: record.publicId, filename: record.filename },
      });
      return record;
    });
  }

  async content(
    publicId: string,
  ): Promise<{ body: Buffer; mimeType: string; filename: string }> {
    const record = await this.deps.repository.findByPublicId(publicId);
    if (record === undefined) {
      throw NOT_FOUND();
    }
    return {
      body: await this.deps.storage.get(this.deps.storage.keyOf(record.storageUri)),
      mimeType: record.mimeType,
      filename: record.filename,
    };
  }

  getByPublicId(orgId: number, publicId: string): Promise<UploadRecord | undefined> {
    return this.deps.repository.getByPublicId(orgId, publicId);
  }

  async remove(orgId: number, publicId: string, actorId: number): Promise<void> {
    const record = await this.deps.repository.getByPublicId(orgId, publicId);
    if (record === undefined) {
      throw NOT_FOUND();
    }
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.markDeleted(trx, record.id, actorId);
      await writeAuditLog(trx, {
        orgId,
        namespaceId: record.namespaceId,
        actorId,
        action: "upload.deleted",
        resourceType: "upload",
        resourceId: record.id,
        before: { publicId: record.publicId, filename: record.filename },
      });
    });
  }
}
