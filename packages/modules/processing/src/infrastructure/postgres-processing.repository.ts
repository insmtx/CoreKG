import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { ParserName } from "../domain/parser-router.js";
import type {
  ParseJob,
  ProcessingRepository,
  Trx,
  VersionContext,
} from "../application/ports.js";

interface VersionRow {
  id: string;
  org_id: string;
  namespace_id: string | null;
  space_id: string;
  document_id: string;
  document_public_id: string;
  version_no: number;
  storage_uri: string;
  mime_type: string;
  parse_status: VersionContext["parseStatus"];
  title: string;
}

const versionOf = (row: VersionRow): VersionContext => ({
  versionId: Number(row.id),
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id ?? row.space_id),
  spaceId: Number(row.space_id ?? row.namespace_id),
  documentId: Number(row.document_id),
  documentPublicId: row.document_public_id,
  versionNo: row.version_no,
  storageUri: row.storage_uri,
  mimeType: row.mime_type,
  parseStatus: row.parse_status,
  fileName: row.title === "" ? "document" : row.title,
});

export class PostgresProcessingRepository implements ProcessingRepository {
  constructor(private readonly db: Db) {}

  async findVersion(versionId: number): Promise<VersionContext | undefined> {
    const result = await sql<VersionRow>`
      select v.id, v.org_id, v.namespace_id, v.space_id, v.document_id,
             v.version_no, v.storage_uri,
             v.mime_type, v.parse_status, d.public_id as document_public_id, d.title
      from document_versions v
      join documents d on d.id = v.document_id
      where v.id = ${versionId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : versionOf(result.rows[0]);
  }

  async markUnsupported(versionId: number, error: string): Promise<void> {
    await sql`
      update document_versions set
        parse_status = 'failed', parse_error = ${error}, updated_at = now()
      where id = ${versionId} and parse_status in ('uploaded', 'parsing')
    `.execute(this.db);
  }

  async markParsed(
    trx: Trx,
    input: { versionId: number; irUri: string; parserVersion: string },
  ): Promise<void> {
    await sql`
      update document_versions set
        parse_status = 'parsed', parse_error = '', ir_uri = ${input.irUri},
        parser_version = ${input.parserVersion}, updated_at = now()
      where id = ${input.versionId} and parse_status in ('uploaded', 'parsing', 'failed')
    `.execute(trx);
  }

  async markFailed(trx: Trx, versionId: number, error: string): Promise<void> {
    await sql`
      update document_versions set
        parse_status = 'failed', parse_error = ${error}, updated_at = now()
      where id = ${versionId} and parse_status in ('uploaded', 'parsing')
    `.execute(trx);
  }

  async markExcelParsed(trx: Trx, versionId: number, parserVersion: string): Promise<void> {
    await sql`
      update document_versions set
        parse_status = 'parsed', parse_error = '', content_kind = 'excel',
        parser_version = ${parserVersion}, updated_at = now()
      where id = ${versionId} and parse_status in ('uploaded', 'parsing', 'failed')
    `.execute(trx);
  }

  async findJob(publicId: string): Promise<ParseJob | undefined> {
    const result = await sql<{
      id: string;
      public_id: string;
      locked_by: string;
      payload: {
        documentVersionId: number;
        parser: ParserName;
        runId?: string;
        stepId?: string;
        stepNo?: number;
      };
      status: "running" | "succeeded";
    }>`
      select id, public_id, locked_by, payload, status from jobs
      where public_id = ${publicId} and queue in ('parse', 'parse_excel')
        and status in ('running', 'succeeded')
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      id: Number(row.id),
      publicId: row.public_id,
      workerId: row.locked_by,
      status: row.status,
      payload: row.payload,
    };
  }
}
