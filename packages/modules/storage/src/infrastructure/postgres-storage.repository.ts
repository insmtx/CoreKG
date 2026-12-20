import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { SensitivityLevel } from "@corekg/permission";
import type {
  DerivativeKind,
  DerivativeStatus,
  MediaKind,
  OwnerKind,
  StorageFileStatus,
  StoredDerivative,
  StoredFile,
} from "../domain/storage.js";
import type {
  Executor,
  FileRepository,
  GetFileInput,
  ListFilesInput,
  NewMediaDerivative,
  NewStorageFile,
  Trx,
} from "../application/ports.js";

interface FileRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  owner_kind: OwnerKind;
  owner_key: string;
  purpose: string;
  filename: string;
  mime_type: string;
  media_kind: MediaKind;
  size_bytes: string;
  sha256: string;
  storage_uri: string;
  sensitivity: SensitivityLevel;
  metadata: unknown;
  retention_class: string;
  expires_at: Date | null;
  status: StorageFileStatus;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const fileOf = (row: FileRow): StoredFile => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  ownerKind: row.owner_kind,
  ownerKey: row.owner_key,
  purpose: row.purpose,
  filename: row.filename,
  mimeType: row.mime_type,
  mediaKind: row.media_kind,
  sizeBytes: Number(row.size_bytes),
  sha256: row.sha256,
  storageUri: row.storage_uri,
  sensitivity: row.sensitivity,
  metadata: (row.metadata ?? {}) as Record<string, unknown>,
  retentionClass: row.retention_class,
  expiresAt: row.expires_at,
  status: row.status,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const FILE_COLUMNS = `
  id, public_id, org_id, namespace_id, owner_kind, owner_key, purpose,
  filename, mime_type, media_kind, size_bytes, sha256, storage_uri,
  sensitivity, metadata, retention_class, expires_at, status,
  created_by, created_at, updated_at`;

interface DerivativeRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  file_id: string;
  derivative_kind: DerivativeKind;
  storage_uri: string;
  mime_type: string | null;
  size_bytes: string;
  metadata: unknown;
  status: DerivativeStatus;
  created_at: Date;
  updated_at: Date;
}

const derivativeOf = (row: DerivativeRow): StoredDerivative => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  fileId: Number(row.file_id),
  derivativeKind: row.derivative_kind,
  storageUri: row.storage_uri,
  mimeType: row.mime_type,
  sizeBytes: Number(row.size_bytes),
  metadata: (row.metadata ?? {}) as Record<string, unknown>,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class PostgresStorageRepository implements FileRepository {
  constructor(readonly db: Db) {}

  async insertFile(trx: Trx, input: NewStorageFile): Promise<StoredFile> {
    const rows = await sql<FileRow>`
      insert into storage_files (
        public_id, org_id, namespace_id, owner_kind, owner_key, purpose,
        filename, mime_type, media_kind, size_bytes, sha256, storage_uri,
        sensitivity, metadata, retention_class, expires_at, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.ownerKind},
        ${input.ownerKey}, ${input.purpose}, ${input.filename}, ${input.mimeType},
        ${input.mediaKind}, ${input.sizeBytes}, ${input.sha256}, ${input.storageUri},
        ${input.sensitivity}, ${JSON.stringify(input.metadata)}::jsonb,
        ${input.retentionClass}, ${input.expiresAt}, ${input.createdBy}
      )
      returning ${sql.raw(FILE_COLUMNS)}
    `.execute(trx);
    return fileOf(rows.rows[0]!);
  }

  async findScoped(executor: Executor, input: GetFileInput): Promise<StoredFile | null> {
    const rows = await sql<FileRow>`
      select ${sql.raw(FILE_COLUMNS)} from storage_files
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and public_id = ${input.publicId}
        ${input.ownerKind === undefined ? sql`` : sql`and owner_kind = ${input.ownerKind}`}
        ${input.ownerKey === undefined ? sql`` : sql`and owner_key = ${input.ownerKey}`}
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : fileOf(rows.rows[0]);
  }

  async findActiveByPublicIds(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    publicIds: string[],
  ): Promise<StoredFile[]> {
    if (publicIds.length === 0) return [];
    const rows = await sql<FileRow>`
      select ${sql.raw(FILE_COLUMNS)} from storage_files
      where org_id = ${orgId} and namespace_id = ${namespaceId} and status = 'active'
        and public_id = any(${sql.val(publicIds)}::varchar[])
    `.execute(executor);
    return rows.rows.map(fileOf);
  }

  async listActive(executor: Executor, input: ListFilesInput): Promise<StoredFile[]> {
    const rows = await sql<FileRow>`
      select ${sql.raw(FILE_COLUMNS)} from storage_files
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and status = 'active'
        ${input.ownerKind === undefined ? sql`` : sql`and owner_kind = ${input.ownerKind}`}
        ${input.ownerKey === undefined ? sql`` : sql`and owner_key = ${input.ownerKey}`}
        and (
          sensitivity = any(${sql.val(input.sensitivityLevels)}::varchar[])
          or (sensitivity = 'restricted' and id = any(${sql.val(input.restrictedAllowIds)}::bigint[]))
        )
      order by created_at desc, id desc
      limit ${input.limit} offset ${input.offset}
    `.execute(executor);
    return rows.rows.map(fileOf);
  }

  async markDeleted(trx: Trx, fileId: number): Promise<void> {
    await sql`
      update storage_files set status = 'deleted', updated_at = now() where id = ${fileId}
    `.execute(trx);
  }

  async insertDerivative(trx: Trx, input: NewMediaDerivative): Promise<StoredDerivative> {
    const rows = await sql<DerivativeRow>`
      insert into media_derivatives (
        public_id, org_id, namespace_id, file_id, derivative_kind,
        storage_uri, mime_type, size_bytes, metadata
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.fileId},
        ${input.derivativeKind}, ${input.storageUri}, ${input.mimeType},
        ${input.sizeBytes}, ${JSON.stringify(input.metadata)}::jsonb
      )
      returning id, public_id, org_id, namespace_id, file_id, derivative_kind,
        storage_uri, mime_type, size_bytes, metadata, status, created_at, updated_at
    `.execute(trx);
    return derivativeOf(rows.rows[0]!);
  }

  async listDerivatives(executor: Executor, fileId: number): Promise<StoredDerivative[]> {
    const rows = await sql<DerivativeRow>`
      select id, public_id, org_id, namespace_id, file_id, derivative_kind,
        storage_uri, mime_type, size_bytes, metadata, status, created_at, updated_at
      from media_derivatives
      where file_id = ${fileId} and status = 'active'
      order by created_at desc, id desc
    `.execute(executor);
    return rows.rows.map(derivativeOf);
  }
}
