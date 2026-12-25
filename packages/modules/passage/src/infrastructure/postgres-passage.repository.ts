import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type { PassageDraft } from "../domain/passage.js";
import type {
  ChunkAcl,
  PassageRepository,
  PassageVersionContext,
  ReembedCandidate,
  StoredChunk,
  Trx,
} from "../application/ports.js";

interface ContextRow {
  version_id: string;
  document_id: string;
  org_id: string;
  namespace_id: string;
  version_no: number;
  document_public_id: string;
  version_public_id: string;
  ir_uri: string;
  content_kind: PassageVersionContext["contentKind"];
  parse_status: string;
  version_status: PassageVersionContext["versionStatus"];
  index_status: PassageVersionContext["indexStatus"];
}

const contextOf = (row: ContextRow): PassageVersionContext => ({
  versionId: Number(row.version_id),
  documentId: Number(row.document_id),
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  versionNo: row.version_no,
  documentPublicId: row.document_public_id,
  versionPublicId: row.version_public_id,
  irUri: row.ir_uri,
  contentKind: row.content_kind,
  parseStatus: row.parse_status,
  versionStatus: row.version_status,
  indexStatus: row.index_status,
});

const vectorOf = (embedding: number[]): string => JSON.stringify(embedding);

export class PostgresPassageRepository implements PassageRepository {
  constructor(private readonly db: Db) {}

  async findVersionContext(versionId: number): Promise<PassageVersionContext | undefined> {
    const result = await sql<ContextRow>`
      select
        v.id as version_id,
        v.document_id,
        v.org_id,
        v.namespace_id,
        v.version_no,
        d.public_id as document_public_id,
        v.public_id as version_public_id,
        v.ir_uri,
        v.content_kind,
        v.parse_status,
        v.status as version_status,
        v.index_status
      from document_versions v
      join documents d on d.id = v.document_id
      where v.id = ${versionId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : contextOf(result.rows[0]);
  }

  async vectorsAvailable(): Promise<boolean> {
    const result = await sql<{ available: boolean }>`
      select exists (
        select 1 from pg_extension where extname = 'vector'
      ) and to_regclass('chunk_vectors') is not null as available
    `.execute(this.db);
    return result.rows[0]?.available === true;
  }

  async saveVersion(
    trx: Trx,
    input: {
      version: PassageVersionContext;
      passages: PassageDraft[];
      chunkerVersion: string;
      profileId: number | null;
      chunkStatus: "pending" | "lexical";
      chunkAcl?: ChunkAcl;
    },
  ): Promise<{ passageIds: number[]; chunks: StoredChunk[] }> {
    const version = input.version;
    const chunkerVersion = input.chunkerVersion;
    const chunkAcl = input.chunkAcl ?? {
      visibility: "space" as const,
      aclRead: [],
      aclDeptRead: [],
      aclOrg: false,
      aclTruncated: false,
    };
    // Replacing chunks of the same chunker version drops their vectors through
    // the FK. Other chunker versions stay active until the new build is ready.
    await sql`
      delete from chunks
      where document_version_id = ${version.versionId}
        and chunker_version = ${chunkerVersion}
    `.execute(trx);
    await sql`
      delete from passages
      where document_version_id = ${version.versionId}
        and chunker_version = ${chunkerVersion}
        and section_no > ${input.passages.length}
    `.execute(trx);

    const passageIds: number[] = [];
    const chunks: StoredChunk[] = [];
    for (const passage of input.passages) {
      const inserted = await sql<{ id: string }>`
        insert into passages (
          public_id, org_id, namespace_id, document_id, document_version_id,
          section_no, heading_path, content, content_type, token_count, page_start,
          page_end, block_refs, chunker_version, status
        ) values (
          ${createId()}, ${version.orgId}, ${version.namespaceId},
          ${version.documentId},
          ${version.versionId}, ${passage.sectionNo}, ${passage.headingPath},
          ${passage.content}, ${passage.contentType}, ${passage.tokenCount},
          ${passage.pageStart}, ${passage.pageEnd}, ${passage.blockRefs},
          ${passage.chunkerVersion}, 'active'
        )
        on conflict (document_version_id, chunker_version, section_no) do update set
          heading_path = excluded.heading_path,
          content = excluded.content,
          content_type = excluded.content_type,
          token_count = excluded.token_count,
          page_start = excluded.page_start,
          page_end = excluded.page_end,
          block_refs = excluded.block_refs,
          status = 'active',
          updated_at = now()
        returning id
      `.execute(trx);
      const passageId = Number(inserted.rows[0]!.id);
      passageIds.push(passageId);

      for (const chunk of passage.chunks) {
        const row = await sql<{ id: string }>`
          insert into chunks (
            public_id, org_id, namespace_id, document_id, document_version_id,
            passage_id, profile_id, chunker_version, sequence, content, token_count, status,
            visibility, acl_read, acl_dept_read, acl_org, acl_truncated
          ) values (
            ${createId()}, ${version.orgId}, ${version.namespaceId},
            ${version.documentId},
            ${version.versionId}, ${passageId}, ${input.profileId}, ${passage.chunkerVersion},
            ${chunk.sequence}, ${chunk.content}, ${chunk.tokenCount}, ${input.chunkStatus},
            ${chunkAcl.visibility}, ${chunkAcl.aclRead}::bigint[],
            ${chunkAcl.aclDeptRead}::bigint[], ${chunkAcl.aclOrg}, ${chunkAcl.aclTruncated}
          )
          returning id
        `.execute(trx);
        chunks.push({
          chunkId: Number(row.rows[0]!.id),
          passageId,
          content: chunk.content,
        });
      }
    }
    if (input.chunkStatus === "lexical") {
      await invalidateOtherChunkers(trx, version.versionId, chunkerVersion);
    }
    return { passageIds, chunks };
  }

  async finalizeChunkerVersion(
    trx: Trx,
    versionId: number,
    chunkerVersion: string,
  ): Promise<void> {
    await invalidateOtherChunkers(trx, versionId, chunkerVersion);
  }

  async setChunkStatuses(
    trx: Trx,
    chunkIds: number[],
    status: "embedded" | "failed",
  ): Promise<void> {
    if (chunkIds.length === 0) {
      return;
    }
    await sql`
      update chunks set status = ${status}, updated_at = now()
      where id = any(${chunkIds})
    `.execute(trx);
  }

  async upsertVectors(
    items: Array<{ chunkId: number; profileId: number; embedding: number[] }>,
  ): Promise<void> {
    for (const item of items) {
      await sql`
        insert into chunk_vectors (chunk_id, profile_id, embedding, updated_at)
        values (${item.chunkId}, ${item.profileId}, ${vectorOf(item.embedding)}::vector, now())
        on conflict (chunk_id, profile_id) do update set
          embedding = excluded.embedding,
          updated_at = now()
      `.execute(this.db);
    }
  }

  async findReembedCandidates(input: {
    orgId: number;
    profileId: number;
    limit: number;
  }): Promise<ReembedCandidate[]> {
    const result = await sql<{ id: string; content: string }>`
      select id, content from chunks
      where org_id = ${input.orgId} and status in ('lexical', 'failed')
      order by id
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({ chunkId: Number(row.id), content: row.content }));
  }

  async markReembedded(input: {
    chunkId: number;
    profileId: number;
    embedding: number[];
  }): Promise<void> {
    await sql`
      update chunks
      set profile_id = ${input.profileId}, status = 'embedded', updated_at = now()
      where id = ${input.chunkId}
    `.execute(this.db);
    await this.upsertVectors([input]);
  }

  async markChunkFailed(chunkId: number): Promise<void> {
    await sql`update chunks set status = 'failed', updated_at = now() where id = ${chunkId}`.execute(
      this.db,
    );
  }

  async invalidateVersion(trx: Trx, versionId: number): Promise<number> {
    const passages = await sql`
      update passages set status = 'invalid', updated_at = now()
      where document_version_id = ${versionId} and status = 'active'
    `.execute(trx);
    await sql`
      update chunks set status = 'invalid', updated_at = now()
      where document_version_id = ${versionId} and status <> 'invalid'
    `.execute(trx);
    if (await this.vectorsAvailable()) {
      await sql`
        delete from chunk_vectors
        where chunk_id in (select id from chunks where document_version_id = ${versionId})
      `.execute(trx);
    }
    return Number(passages.numAffectedRows ?? 0);
  }

  async versionIdsForDocument(documentId: number): Promise<number[]> {
    const result = await sql<{ id: string }>`
      select id from document_versions
      where document_id = ${documentId} and status <> 'invalid'
      order by id
    `.execute(this.db);
    return result.rows.map((row) => Number(row.id));
  }

  async findStaleChunkerVersions(input: {
    targetChunkerVersion: string;
    orgId?: number;
    namespaceId?: number;
    limit: number;
    afterVersionId?: number;
  }): Promise<{ versionIds: number[]; nextCursor: number | null }> {
    const orgId = input.orgId ?? null;
    const namespaceId = input.namespaceId ?? null;
    const afterVersionId = input.afterVersionId ?? null;
    const result = await sql<{ version_id: string }>`
      select v.id as version_id
      from document_versions v
      join documents d on d.id = v.document_id
      where d.current_version_id = v.id
        and d.status = 'active'
        and v.status = 'active'
        and v.content_kind = 'text'
        and v.parse_status = 'parsed'
        and (${orgId}::bigint is null or v.org_id = ${orgId})
        and (${namespaceId}::bigint is null or v.namespace_id = ${namespaceId})
        and (${afterVersionId}::bigint is null or v.id > ${afterVersionId})
        and exists (
          select 1 from passages p
          where p.document_version_id = v.id
            and p.status = 'active'
            and p.chunker_version <> ${input.targetChunkerVersion}
        )
      order by v.id
      limit ${input.limit + 1}
    `.execute(this.db);
    const ids = result.rows.map((row) => Number(row.version_id));
    const hasMore = ids.length > input.limit;
    const versionIds = hasMore ? ids.slice(0, input.limit) : ids;
    return {
      versionIds,
      nextCursor: hasMore ? (versionIds.at(-1) ?? null) : null,
    };
  }

  async chunkerStatus(input: {
    targetChunkerVersion: string;
    orgId?: number;
    namespaceId?: number;
  }): Promise<{
    totalVersions: number;
    staleVersions: number;
    byChunkerVersion: Array<{ chunkerVersion: string; versions: number }>;
  }> {
    const orgId = input.orgId ?? null;
    const namespaceId = input.namespaceId ?? null;
    const totals = await sql<{ total_versions: number; stale_versions: number }>`
      select
        count(*)::int as total_versions,
        count(*) filter (
          where exists (
            select 1 from passages old
            where old.document_version_id = v.id
              and old.status = 'active'
              and old.chunker_version <> ${input.targetChunkerVersion}
          )
        )::int as stale_versions
      from document_versions v
      join documents d on d.id = v.document_id
      where d.current_version_id = v.id
        and d.status = 'active'
        and v.status = 'active'
        and v.content_kind = 'text'
        and v.parse_status = 'parsed'
        and (${orgId}::bigint is null or v.org_id = ${orgId})
        and (${namespaceId}::bigint is null or v.namespace_id = ${namespaceId})
        and exists (
          select 1 from passages p
          where p.document_version_id = v.id and p.status = 'active'
        )
    `.execute(this.db);
    const byVersion = await sql<{ chunker_version: string; versions: number }>`
      select p.chunker_version, count(distinct v.id)::int as versions
      from document_versions v
      join documents d on d.id = v.document_id
      join passages p on p.document_version_id = v.id and p.status = 'active'
      where d.current_version_id = v.id
        and d.status = 'active'
        and v.status = 'active'
        and v.content_kind = 'text'
        and v.parse_status = 'parsed'
        and (${orgId}::bigint is null or v.org_id = ${orgId})
        and (${namespaceId}::bigint is null or v.namespace_id = ${namespaceId})
      group by p.chunker_version
      order by p.chunker_version
    `.execute(this.db);
    return {
      totalVersions: Number(totals.rows[0]?.total_versions ?? 0),
      staleVersions: Number(totals.rows[0]?.stale_versions ?? 0),
      byChunkerVersion: byVersion.rows.map((row) => ({
        chunkerVersion: row.chunker_version,
        versions: Number(row.versions),
      })),
    };
  }

  async countPassages(versionId: number): Promise<number> {
    const result = await sql<{ count: string }>`
      select count(*) as count from passages
      where document_version_id = ${versionId} and status = 'active'
    `.execute(this.db);
    return Number(result.rows[0]?.count ?? 0);
  }
}


async function invalidateOtherChunkers(
  trx: Trx,
  versionId: number,
  chunkerVersion: string,
): Promise<void> {
  await sql`
    update passages set status = 'invalid', updated_at = now()
    where document_version_id = ${versionId}
      and chunker_version <> ${chunkerVersion}
      and status = 'active'
  `.execute(trx);
  await sql`
    delete from chunks
    where document_version_id = ${versionId}
      and chunker_version <> ${chunkerVersion}
  `.execute(trx);
}
