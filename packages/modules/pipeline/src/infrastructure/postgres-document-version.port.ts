import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  DocumentVersionPort,
  Trx,
  VersionContext,
} from "../application/ports.js";
import type { ContentKind } from "../domain/profile.js";

interface VersionRow {
  id: string;
  org_id: string;
  namespace_id: string;
  document_id: string;
  mime_type: string;
  content_kind: ContentKind;
  title: string;
}

export class PostgresDocumentVersionPort implements DocumentVersionPort {
  constructor(private readonly db: Db) {}

  async setProfileVersion(
    trx: Trx,
    versionId: number,
    profileVersion: number,
  ): Promise<void> {
    await sql`
      update document_versions
      set profile_version = ${profileVersion}, updated_at = now()
      where id = ${versionId}
    `.execute(trx);
  }

  async resetForReparse(trx: Trx, versionId: number): Promise<void> {
    await sql`
      update document_versions set
        parse_status = 'uploaded', parse_error = '', parse_started_at = null,
        parse_duration_ms = 0, index_status = 'pending', index_error = '',
        index_duration_ms = 0, updated_at = now()
      where id = ${versionId} and status = 'active'
    `.execute(trx);
  }

  async findVersionContext(versionId: number): Promise<VersionContext | undefined> {
    const result = await sql<VersionRow>`
      select v.id, v.org_id, v.namespace_id, v.namespace_id, v.document_id, v.mime_type,
             v.content_kind, d.title
      from document_versions v
      join documents d on d.id = v.document_id
      where v.id = ${versionId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      versionId: Number(row.id),
      documentId: Number(row.document_id),
      orgId: Number(row.org_id),
      namespaceId: Number(row.namespace_id),
      mimeType: row.mime_type,
      fileName: row.title === "" ? "document" : row.title,
      contentKind: row.content_kind,
    };
  }
}
