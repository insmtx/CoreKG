import { sql } from "kysely";
import { withTransaction, type Db } from "@corekg/framework";
import type {
  PassageHit,
  PassageSearchFilter,
  PassageSearchPort,
} from "../application/search-port.js";

interface HitRow {
  chunk_id: string;
  passage_id: string;
  passage_public_id: string;
  document_id: string;
  document_public_id: string;
  document_version_id: string;
  document_version_public_id: string;
  space_id: string;
  content: string;
  content_type: string;
  page_start: number | null;
  page_end: number | null;
  block_refs: string[];
  acl_truncated: boolean;
  created_at: Date;
  token_count: number;
  score: number | string;
}

const hitOf = (row: HitRow): PassageHit => ({
  chunkId: Number(row.chunk_id),
  passageId: Number(row.passage_id),
  passagePublicId: row.passage_public_id,
  documentId: Number(row.document_id),
  documentPublicId: row.document_public_id,
  documentVersionId: Number(row.document_version_id),
  documentVersionPublicId: row.document_version_public_id,
  spaceId: Number(row.space_id),
  content: row.content,
  contentType: row.content_type,
  pageStart: row.page_start,
  pageEnd: row.page_end,
  blockRefs: row.block_refs,
  aclTruncated: row.acl_truncated,
  createdAt: row.created_at,
  tokenCount: row.token_count,
  score: Number(row.score),
});

/**
 * Read-side SQL over passages/chunks. The scope filters are deliberately
 * repeated in both retrievers: a hit is only valid for the current, active
 * version of an active document in a caller-visible space.
 */
export class PostgresPassageSearch implements PassageSearchPort {
  constructor(private readonly db: Db) {}

  async vectorAvailable(): Promise<{ enabled: boolean; reason: string }> {
    const result = await sql<{ available: boolean }>`
      select exists (
        select 1 from pg_extension where extname = 'vector'
      ) and to_regclass('chunk_vectors') is not null as available
    `.execute(this.db);
    return result.rows[0]?.available === true
      ? { enabled: true, reason: "" }
      : { enabled: false, reason: "pgvector_not_installed" };
  }

  async keyword(filter: PassageSearchFilter): Promise<PassageHit[]> {
    if (filter.spaceIds.length === 0) {
      return [];
    }
    return withTransaction(this.db, async (trx) => {
      await sql`set local statement_timeout = '1500ms'`.execute(trx);
      const result = await sql<HitRow>`
        select
          c.id as chunk_id,
          p.id as passage_id,
          p.public_id as passage_public_id,
          d.id as document_id,
          d.public_id as document_public_id,
          v.id as document_version_id,
          v.public_id as document_version_public_id,
          c.space_id,
          p.content,
          p.content_type,
          p.page_start,
          p.page_end,
          p.block_refs,
          c.acl_truncated,
          p.created_at,
          p.token_count,
          greatest(
            ts_rank_cd(c.content_tsv, plainto_tsquery('simple', ${filter.query})),
            similarity(c.content, ${filter.query})
          ) as score
        from chunks c
        join passages p on p.id = c.passage_id
        join document_versions v on v.id = c.document_version_id
        join documents d on d.id = c.document_id
        where c.org_id = ${filter.orgId}
          and c.space_id = any(${filter.spaceIds}::bigint[])
          and d.current_version_id = v.id
          and d.status = 'active'
          and v.status = 'active'
          and p.status = 'active'
          and c.status in ('embedded', 'lexical')
          and not (c.document_id = any(${filter.deniedDocumentIds}::bigint[]))
          and (
            c.acl_truncated
            or c.visibility = 'space'
            or c.acl_read && ${filter.subjectIds}::bigint[]
          )
          and (
            c.content_tsv @@ plainto_tsquery('simple', ${filter.query})
            or c.content % ${filter.query}
            or c.content ilike '%' || ${filter.query} || '%'
          )
        order by score desc, c.id
        limit ${filter.limit}
      `.execute(trx);
      return result.rows.map(hitOf);
    });
  }

  async vector(filter: PassageSearchFilter, embedding: number[]): Promise<PassageHit[]> {
    if (filter.spaceIds.length === 0 || filter.profileId === null) {
      return [];
    }
    const vector = JSON.stringify(embedding);
    return withTransaction(this.db, async (trx) => {
      await sql`set local statement_timeout = '1500ms'`.execute(trx);
      const result = await sql<HitRow>`
        select
          c.id as chunk_id,
          p.id as passage_id,
          p.public_id as passage_public_id,
          d.id as document_id,
          d.public_id as document_public_id,
          v.id as document_version_id,
          v.public_id as document_version_public_id,
          c.space_id,
          p.content,
          p.content_type,
          p.page_start,
          p.page_end,
          p.block_refs,
          c.acl_truncated,
          p.created_at,
          p.token_count,
          1 - (cv.embedding <=> ${vector}::vector) as score
        from chunks c
        join passages p on p.id = c.passage_id
        join document_versions v on v.id = c.document_version_id
        join documents d on d.id = c.document_id
        join chunk_vectors cv on cv.chunk_id = c.id and cv.profile_id = c.profile_id
        where c.org_id = ${filter.orgId}
          and c.space_id = any(${filter.spaceIds}::bigint[])
          and c.status = 'embedded'
          and c.profile_id = ${filter.profileId}
          and d.current_version_id = v.id
          and d.status = 'active'
          and v.status = 'active'
          and p.status = 'active'
          and not (c.document_id = any(${filter.deniedDocumentIds}::bigint[]))
          and (
            c.acl_truncated
            or c.visibility = 'space'
            or c.acl_read && ${filter.subjectIds}::bigint[]
          )
        order by cv.embedding <=> ${vector}::vector, c.id
        limit ${filter.limit}
      `.execute(trx);
      return result.rows.map(hitOf);
    });
  }
}
