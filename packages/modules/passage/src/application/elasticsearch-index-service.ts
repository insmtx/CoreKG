import { sql } from "kysely";
import {
  recordElasticsearchSync,
  recordSearchReconcile,
  type Db,
} from "@corekg/framework";
import type {
  ElasticsearchChunkClient,
  ElasticsearchIndexOptions,
  EsSearchHit,
} from "./elasticsearch-ports.js";

interface VersionStateRow {
  id: string;
  status: string;
  document_status: string;
  current_version_id: string | null;
  namespace_id: string;
}

interface ChunkRow {
  chunk_id: string;
  passage_id: string;
  document_id: string;
  document_version_id: string;
  org_id: string;
  namespace_id: string;
  chunk_public_id: string;
  passage_public_id: string;
  document_public_id: string;
  document_version_public_id: string;
  namespace_public_id: string;
  document_title: string;
  content: string;
  passage_content: string;
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
  block_refs: string[];
  content_type: string;
  visibility: string;
  acl_read: string[] | number[];
  acl_dept_read: string[] | number[];
  acl_org: boolean;
  acl_truncated: boolean;
  chunk_status: string;
  passage_status: string;
  version_status: string;
  document_status: string;
  chunker_version: string;
  embedding_profile_id: string | null;
  token_count: number;
  created_at: Date;
}

export interface EsSyncResult {
  indexed: number;
  chunkIds: number[];
  deleted: boolean;
}

export interface EsReconcileResult {
  versionsSynced: number;
  chunksIndexed: number;
  staleDeleted: number;
  durationMs: number;
  completedAt: string;
}

export interface EsReconcileStatus {
  ok: boolean;
  namespaceId: number | null;
  versionsSynced: number;
  chunksIndexed: number;
  staleDeleted: number;
  durationMs: number;
  completedAt: string;
  error?: string;
}

function numberArray(value: string[] | number[] | null | undefined): number[] {
  return (value ?? []).map(Number).filter((item) => Number.isInteger(item));
}

function documentOf(row: ChunkRow, updatedAt: string) {
  return {
    chunk_id: Number(row.chunk_id),
    passage_id: Number(row.passage_id),
    document_id: Number(row.document_id),
    document_version_id: Number(row.document_version_id),
    namespace_id: Number(row.namespace_id),
    org_id: Number(row.org_id),
    chunk_public_id: row.chunk_public_id,
    passage_public_id: row.passage_public_id,
    document_public_id: row.document_public_id,
    document_version_public_id: row.document_version_public_id,
    namespace_public_id: row.namespace_public_id,
    document_title: row.document_title,
    content: row.content,
    passage_content: row.passage_content,
    heading_path: row.heading_path,
    page_start: row.page_start,
    page_end: row.page_end,
    block_refs: row.block_refs,
    content_type: row.content_type,
    status: "active",
    visibility: row.visibility,
    acl_read: numberArray(row.acl_read),
    acl_dept_read: numberArray(row.acl_dept_read),
    acl_org: row.acl_org === true,
    acl_truncated: row.acl_truncated,
    document_status: row.document_status,
    version_status: row.version_status,
    passage_status: row.passage_status,
    chunk_status: row.chunk_status,
    chunker_version: row.chunker_version,
    embedding_profile_id:
      row.embedding_profile_id === null ? null : Number(row.embedding_profile_id),
    token_count: row.token_count,
    source_type: "file",
    created_at: row.created_at.toISOString(),
    updated_at: updatedAt,
  };
}

/** Projects PG-authoritative chunks into Elasticsearch and reconciles drift. */
export class ElasticsearchIndexService {
  private readonly db: Db;
  private readonly client: ElasticsearchChunkClient;
  private readonly index: string;
  private readonly refresh: boolean;
  private lastReconcile: EsReconcileStatus | undefined;

  constructor(options: ElasticsearchIndexOptions) {
    this.db = options.db;
    this.client = options.client;
    this.index = options.index;
    this.refresh = options.refresh ?? true;
  }

  /** Latest reconcile summary for health checks and the internal status route. */
  lastReconcileStatus(): EsReconcileStatus | undefined {
    return this.lastReconcile;
  }

  async deleteVersion(versionId: number): Promise<void> {
    await this.client.deleteByQuery(
      this.index,
      { term: { document_version_id: versionId } },
      { refresh: this.refresh },
    );
  }

  async deleteDocument(documentId: number): Promise<void> {
    await this.client.deleteByQuery(
      this.index,
      { term: { document_id: documentId } },
      { refresh: this.refresh },
    );
  }

  async syncVersion(versionId: number): Promise<EsSyncResult> {
    const started = Date.now();
    try {
      const result = await this.syncVersionInternal(versionId);
      recordElasticsearchSync({
        indexed: result.indexed,
        deleted: result.deleted,
        durationMs: Date.now() - started,
        ok: true,
      });
      return result;
    } catch (error) {
      recordElasticsearchSync({
        indexed: 0,
        deleted: false,
        durationMs: Date.now() - started,
        ok: false,
        error: errorMessage(error),
      });
      throw error;
    }
  }

  private async syncVersionInternal(versionId: number): Promise<EsSyncResult> {
    const state = await sql<VersionStateRow>`
      select v.id, v.status, d.status as document_status,
             d.current_version_id, v.namespace_id
      from document_versions v
      join documents d on d.id = v.document_id
      where v.id = ${versionId}
    `.execute(this.db);
    const current = state.rows[0];
    if (
      current === undefined ||
      current.status !== "active" ||
      current.document_status !== "active" ||
      Number(current.current_version_id) !== versionId
    ) {
      await this.deleteVersion(versionId);
      return { indexed: 0, chunkIds: [], deleted: true };
    }

    const rows = await sql<ChunkRow>`
      select
        c.id as chunk_id, p.id as passage_id, d.id as document_id,
        v.id as document_version_id, c.org_id, c.namespace_id,
        c.public_id as chunk_public_id, p.public_id as passage_public_id,
        d.public_id as document_public_id, v.public_id as document_version_public_id,
        ns.public_id as namespace_public_id, d.title as document_title,
        c.content, p.content as passage_content, p.heading_path,
        p.page_start, p.page_end, p.block_refs, p.content_type,
        c.visibility, c.acl_read, c.acl_dept_read, c.acl_org, c.acl_truncated,
        c.status as chunk_status, p.status as passage_status,
        v.status as version_status, d.status as document_status,
        c.chunker_version, c.profile_id as embedding_profile_id,
        p.token_count, p.created_at
      from chunks c
      join passages p on p.id = c.passage_id
      join document_versions v on v.id = c.document_version_id
      join documents d on d.id = c.document_id
      join namespaces ns on ns.id = c.namespace_id
      where c.document_version_id = ${versionId}
        and d.current_version_id = v.id
        and d.status = 'active'
        and v.status = 'active'
        and p.status = 'active'
        and c.status in ('embedded', 'lexical')
      order by c.id
    `.execute(this.db);

    const updatedAt = new Date().toISOString();
    const chunkIds = rows.rows.map((row) => Number(row.chunk_id));
    await this.deleteVersion(versionId);
    if (rows.rows.length > 0) {
      await this.bulkInBatches(rows.rows, updatedAt);
    }
    return { indexed: rows.rows.length, chunkIds, deleted: false };
  }

  /**
   * Large passages repeat their full text on every chunk document; sending a
   * whole version in one bulk request can exceed the ES HTTP timeout. Split by
   * document count and payload bytes while keeping each batch individually fast.
   */
  private async bulkInBatches(rows: readonly ChunkRow[], updatedAt: string): Promise<void> {
    const maxDocs = 50;
    const maxBytes = 400_000;
    let operations: Array<Record<string, unknown>> = [];
    let bytes = 0;
    let count = 0;
    const flush = async (): Promise<void> => {
      if (operations.length === 0) {
        return;
      }
      await this.client.bulk(this.index, operations, { refresh: this.refresh });
      operations = [];
      bytes = 0;
      count = 0;
    };
    for (const row of rows) {
      const document = documentOf(row, updatedAt);
      const size = Buffer.byteLength(JSON.stringify(document), "utf8") + 64;
      if (operations.length > 0 && (count >= maxDocs || bytes + size > maxBytes)) {
        await flush();
      }
      operations.push(
        { index: { _index: this.index, _id: row.chunk_id } },
        document,
      );
      bytes += size;
      count += 1;
    }
    await flush();
  }

  async reconcile(input: { namespaceId?: number } = {}): Promise<EsReconcileResult> {
    const started = Date.now();
    const namespaceId = input.namespaceId ?? null;
    try {
      const versions = await sql<{ id: string }>`
        select v.id
        from document_versions v
        join documents d on d.id = v.document_id
        where d.current_version_id = v.id
          and d.status = 'active'
          and v.status = 'active'
          and exists (
            select 1 from chunks c
            where c.document_version_id = v.id and c.status in ('embedded', 'lexical')
          )
          and (${namespaceId}::bigint is null or v.namespace_id = ${namespaceId}::bigint)
        order by v.id
      `.execute(this.db);

      const expected = new Set<number>();
      let chunksIndexed = 0;
      for (const version of versions.rows) {
        const result = await this.syncVersion(Number(version.id));
        chunksIndexed += result.indexed;
        for (const chunkId of result.chunkIds) {
          expected.add(chunkId);
        }
      }

      const response = (await this.client.search(this.index, {
        size: 10_000,
        _source: false,
        query: namespaceId === null ? { match_all: {} } : { term: { namespace_id: namespaceId } },
      })) as { hits?: { hits?: EsSearchHit[] } };
      const stale = (response.hits?.hits ?? [])
        .map((hit) => hit._id)
        .filter((id): id is string => typeof id === "string" && id !== "")
        .filter((id) => !expected.has(Number(id)));
      if (stale.length > 0) {
        const operations = stale.flatMap((id) => [
          { delete: { _index: this.index, _id: id } },
        ]);
        await this.client.bulk(this.index, operations, { refresh: this.refresh });
      }
      const durationMs = Date.now() - started;
      const completedAt = new Date().toISOString();
      const result: EsReconcileResult = {
        versionsSynced: versions.rows.length,
        chunksIndexed,
        staleDeleted: stale.length,
        durationMs,
        completedAt,
      };
      this.lastReconcile = { ok: true, namespaceId, ...result };
      recordSearchReconcile({ ...result, ok: true });
      return result;
    } catch (error) {
      const durationMs = Date.now() - started;
      const message = errorMessage(error);
      this.lastReconcile = {
        ok: false,
        namespaceId,
        versionsSynced: 0,
        chunksIndexed: 0,
        staleDeleted: 0,
        durationMs,
        completedAt: new Date().toISOString(),
        error: message,
      };
      recordSearchReconcile({
        versionsSynced: 0,
        chunksIndexed: 0,
        staleDeleted: 0,
        durationMs,
        ok: false,
        error: message,
      });
      throw error;
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
