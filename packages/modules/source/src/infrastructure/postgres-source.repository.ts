import { sql } from "kysely";
import { AppError, type Db } from "@corekg/framework";
import type {
  Source,
  SourceStatus,
  SourceType,
  SyncMode,
  SyncRecord,
} from "../domain/source.js";
import type {
  CreateSourceInput,
  SourceRepository,
  SourceVersion,
  Trx,
  UpdateSourceInput,
} from "../application/ports.js";

interface SourceRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string | null;
  space_id: string;
  source_type: SourceType;
  name: string;
  config: unknown;
  sync_mode: SyncMode;
  schedule_cron: string;
  sync_status: Source["syncStatus"];
  last_sync_at: Date | null;
  status: SourceStatus;
  created_at: Date;
}

const sourceOf = (row: SourceRow): Source => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id ?? row.space_id),
  spaceId: Number(row.space_id ?? row.namespace_id),
  sourceType: row.source_type,
  name: row.name,
  config: row.config,
  syncMode: row.sync_mode,
  scheduleCron: row.schedule_cron,
  syncStatus: row.sync_status,
  lastSyncAt: row.last_sync_at,
  status: row.status,
  createdAt: row.created_at,
});

interface RecordRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string | null;
  space_id: string;
  source_id: string;
  job_id: string;
  mode: string;
  started_at: Date;
  finished_at: Date | null;
  result: SyncRecord["result"];
  created_count: number;
  updated_count: number;
  deleted_count: number;
  failed_count: number;
  error: string;
  cursor_before: unknown;
  cursor_after: unknown;
}

const recordOf = (row: RecordRow): SyncRecord => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id ?? row.space_id),
  spaceId: Number(row.space_id ?? row.namespace_id),
  sourceId: Number(row.source_id),
  jobId: Number(row.job_id),
  mode: row.mode,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  result: row.result,
  createdCount: row.created_count,
  updatedCount: row.updated_count,
  deletedCount: row.deleted_count,
  failedCount: row.failed_count,
  error: row.error,
  cursorBefore: row.cursor_before,
  cursorAfter: row.cursor_after,
});

interface VersionRow {
  id: string;
  source_id: string;
  external_id: string;
  external_revision: string;
  content_hash: string;
  mime_type: string;
  storage_uri: string;
  document_id: string | null;
  document_version_id: string | null;
  document_public_id: string | null;
}

const versionOf = (row: VersionRow): SourceVersion => ({
  id: Number(row.id),
  sourceId: Number(row.source_id),
  externalId: row.external_id,
  externalRevision: row.external_revision,
  contentHash: row.content_hash,
  mimeType: row.mime_type,
  storageUri: row.storage_uri,
  documentId: row.document_id === null ? null : Number(row.document_id),
  documentVersionId:
    row.document_version_id === null ? null : Number(row.document_version_id),
  documentPublicId: row.document_public_id,
});

const CONFLICT = (message: string): AppError => new AppError("source_conflict", 409, message);

export class PostgresSourceRepository implements SourceRepository {
  constructor(private readonly db: Db) {}

  async create(input: CreateSourceInput): Promise<Source> {
    try {
      const result = await sql<SourceRow>`
        insert into sources (
          public_id, org_id, space_id, namespace_id, source_type, name, config,
          sync_mode, schedule_cron, created_by
        ) values (
          ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId},
          ${input.sourceType}, ${input.name}, ${JSON.stringify(input.config)}::jsonb,
          ${input.syncMode}, ${input.scheduleCron}, ${input.createdBy}
        )
        returning *
      `.execute(this.db);
      return sourceOf(result.rows[0]!);
    } catch (error) {
      if (uniqueViolation(error, "uk_sources_space_name")) {
        throw CONFLICT("source_name_taken");
      }
      throw error;
    }
  }

  async findById(id: number): Promise<Source | undefined> {
    const result = await sql<SourceRow>`select * from sources where id = ${id}`.execute(this.db);
    return result.rows[0] === undefined ? undefined : sourceOf(result.rows[0]);
  }

  async findByPublicId(orgId: number, publicId: string): Promise<Source | undefined> {
    const result = await sql<SourceRow>`
      select * from sources where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : sourceOf(result.rows[0]);
  }

  async list(namespaceId: number): Promise<Source[]> {
    const result = await sql<SourceRow>`
      select * from sources
      where coalesce(namespace_id, space_id) = ${namespaceId} and status <> 'deleted'
      order by id desc
    `.execute(this.db);
    return result.rows.map(sourceOf);
  }

  async update(id: number, input: UpdateSourceInput): Promise<Source | undefined> {
    const result = await sql<SourceRow>`
      update sources set
        name = case when ${input.name !== undefined} then ${input.name ?? ""} else name end,
        config = case when ${input.config !== undefined}
          then ${JSON.stringify(input.config ?? {})}::jsonb else config end,
        sync_mode = case when ${input.syncMode !== undefined}
          then ${input.syncMode ?? "manual"} else sync_mode end,
        schedule_cron = case when ${input.scheduleCron !== undefined}
          then ${input.scheduleCron ?? ""} else schedule_cron end,
        status = case when ${input.status !== undefined}
          then ${input.status ?? "active"} else status end,
        updated_at = now()
      where id = ${id} and status <> 'deleted'
      returning *
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : sourceOf(result.rows[0]);
  }

  async softDelete(id: number): Promise<void> {
    await sql`
      update sources set status = 'deleted', updated_at = now() where id = ${id}
    `.execute(this.db);
  }

  async setSyncState(
    sourceId: number,
    syncStatus: Source["syncStatus"],
    lastSyncAt?: Date,
  ): Promise<void> {
    await sql`
      update sources set
        sync_status = ${syncStatus},
        last_sync_at = coalesce(${lastSyncAt ?? null}, last_sync_at),
        updated_at = now()
      where id = ${sourceId}
    `.execute(this.db);
  }

  async createSyncRecord(input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    sourceId: number;
    mode: string;
    cursorBefore: unknown;
  }): Promise<SyncRecord> {
    try {
      const result = await sql<RecordRow>`
        insert into sync_records (
          public_id, org_id, space_id, namespace_id, source_id, mode, cursor_before
        ) values (
          ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId},
          ${input.sourceId}, ${input.mode},
          ${JSON.stringify(input.cursorBefore ?? {})}::jsonb
        )
        returning *
      `.execute(this.db);
      return recordOf(result.rows[0]!);
    } catch (error) {
      if (uniqueViolation(error, "uk_sync_records_running")) {
        throw CONFLICT("sync_running");
      }
      throw error;
    }
  }

  async findSyncRecord(id: number): Promise<SyncRecord | undefined> {
    const result = await sql<RecordRow>`
      select * from sync_records where id = ${id}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : recordOf(result.rows[0]);
  }

  async attachJob(recordId: number, jobId: number): Promise<void> {
    await sql`update sync_records set job_id = ${jobId} where id = ${recordId}`.execute(this.db);
  }

  async finishSyncRecord(
    trx: Trx,
    recordId: number,
    input: {
      result: Exclude<SyncRecord["result"], "running">;
      createdCount: number;
      updatedCount: number;
      deletedCount: number;
      failedCount: number;
      error: string;
      cursorAfter: unknown;
    },
  ): Promise<void> {
    await sql`
      update sync_records set
        result = ${input.result},
        created_count = ${input.createdCount},
        updated_count = ${input.updatedCount},
        deleted_count = ${input.deletedCount},
        failed_count = ${input.failedCount},
        error = ${input.error},
        cursor_after = ${JSON.stringify(input.cursorAfter ?? {})}::jsonb,
        finished_at = now()
      where id = ${recordId} and result = 'running'
    `.execute(trx);
  }

  async getCursor(sourceId: number): Promise<unknown> {
    const result = await sql<{ cursor: unknown }>`
      select cursor from source_cursors where source_id = ${sourceId}
    `.execute(this.db);
    return result.rows[0]?.cursor ?? {};
  }

  async setCursor(sourceId: number, cursor: unknown): Promise<void> {
    await sql`
      insert into source_cursors (source_id, cursor)
      values (${sourceId}, ${JSON.stringify(cursor ?? {})}::jsonb)
      on conflict (source_id) do update set cursor = excluded.cursor, updated_at = now()
    `.execute(this.db);
  }

  async findVersionByHash(
    sourceId: number,
    externalId: string,
    contentHash: string,
  ): Promise<SourceVersion | undefined> {
    const result = await sql<VersionRow>`
      select v.*, d.public_id as document_public_id
      from source_versions v
      left join documents d on d.id = v.document_id
      where v.source_id = ${sourceId}
        and v.external_id = ${externalId}
        and v.content_hash = ${contentHash}
      limit 1
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : versionOf(result.rows[0]);
  }

  async latestVersion(sourceId: number, externalId: string): Promise<SourceVersion | undefined> {
    const result = await sql<VersionRow>`
      select v.*, d.public_id as document_public_id
      from source_versions v
      left join documents d on d.id = v.document_id
      where v.source_id = ${sourceId} and v.external_id = ${externalId}
      order by v.id desc
      limit 1
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : versionOf(result.rows[0]);
  }

  async insertVersion(input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    sourceId: number;
    externalId: string;
    externalRevision: string;
    contentHash: string;
    mimeType: string;
    storageUri: string;
    documentId: number;
    documentVersionId: number;
  }): Promise<SourceVersion> {
    const result = await sql<VersionRow>`
      insert into source_versions (
        public_id, org_id, space_id, namespace_id, source_id, external_id,
        external_revision, content_hash, mime_type, storage_uri, document_id,
        document_version_id
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId},
        ${input.sourceId}, ${input.externalId}, ${input.externalRevision},
        ${input.contentHash}, ${input.mimeType}, ${input.storageUri},
        ${input.documentId}, ${input.documentVersionId}
      )
      on conflict (source_id, external_id, content_hash) do update
        set external_revision = excluded.external_revision
      returning *
    `.execute(this.db);
    return versionOf(result.rows[0]!);
  }

  async listTrackedDocuments(
    sourceId: number,
  ): Promise<Array<{ externalId: string; documentId: number; documentPublicId: string }>> {
    const result = await sql<{
      external_id: string;
      document_id: string;
      public_id: string;
    }>`
      select distinct on (v.external_id)
        v.external_id, v.document_id, d.public_id
      from source_versions v
      join documents d on d.id = v.document_id
      where v.source_id = ${sourceId} and d.status = 'active'
      order by v.external_id, v.id desc
    `.execute(this.db);
    return result.rows.map((row) => ({
      externalId: row.external_id,
      documentId: Number(row.document_id),
      documentPublicId: row.public_id,
    }));
  }
}

function uniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as { code?: string; constraint?: string };
  return candidate.code === "23505" && candidate.constraint === constraint;
}
