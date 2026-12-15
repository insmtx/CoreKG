import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Trx, UploadInsert, UploadRepository } from "../application/ports.js";
import type { UploadKind, UploadRecord } from "../domain/upload.js";

interface UploadRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string | null;
  space_id: string;
  kind: string;
  purpose: string;
  filename: string;
  mime_type: string;
  size: string;
  storage_uri: string;
  created_by: string;
}

function toRecord(row: UploadRow): UploadRecord {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id ?? row.space_id),
    spaceId: Number(row.space_id ?? row.namespace_id),
    kind: row.kind as UploadKind,
    purpose: row.purpose,
    filename: row.filename,
    mimeType: row.mime_type,
    size: Number(row.size),
    storageUri: row.storage_uri,
    createdBy: Number(row.created_by),
  };
}

export class PostgresUploadRepository implements UploadRepository {
  constructor(private readonly db: Db) {}

  async insert(trx: Trx, input: UploadInsert): Promise<UploadRecord> {
    const result = await sql<UploadRow>`
      insert into uploads (
        public_id, org_id, space_id, namespace_id, kind, purpose, filename, mime_type, size,
        content_hash, storage_uri, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId}, ${input.kind}, ${input.purpose},
        ${input.filename}, ${input.mimeType}, ${input.size}, ${input.contentHash},
        ${input.storageUri}, ${input.createdBy}
      )
      returning *
    `.execute(trx);
    return toRecord(result.rows[0]!);
  }

  async findByPublicId(publicId: string): Promise<UploadRecord | undefined> {
    const result = await sql<UploadRow>`
      select * from uploads where public_id = ${publicId} and status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRecord(row);
  }

  async getByPublicId(orgId: number, publicId: string): Promise<UploadRecord | undefined> {
    const result = await sql<UploadRow>`
      select * from uploads
      where public_id = ${publicId} and org_id = ${orgId} and status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRecord(row);
  }

  async markDeleted(trx: Trx, id: number): Promise<void> {
    await sql`update uploads set status = 'deleted' where id = ${id}`.execute(trx);
  }
}
