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
  document_title: string;
  document_version_id: string;
  document_version_public_id: string;
  namespace_id: string;
  content: string;
  content_type: string;
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
  block_refs: string[];
  acl_truncated: boolean;
  created_at: Date;
  token_count: number;
  score: number | string;
}

// A retriever that blows this budget is dropped as degraded; 5s accommodates
// remote PostgreSQL latency while still bounding pathological scans.
const DEFAULT_SEARCH_STATEMENT_TIMEOUT_MS = 5_000;
const MIN_SEARCH_STATEMENT_TIMEOUT_MS = 500;
const MAX_SEARCH_STATEMENT_TIMEOUT_MS = 30_000;

export interface PostgresPassageSearchOptions {
  statementTimeoutMs?: number;
}

const hitOf = (row: HitRow): PassageHit => ({
  chunkId: Number(row.chunk_id),
  passageId: Number(row.passage_id),
  passagePublicId: row.passage_public_id,
  documentId: Number(row.document_id),
  documentPublicId: row.document_public_id,
  documentTitle: row.document_title,
  documentVersionId: Number(row.document_version_id),
  documentVersionPublicId: row.document_version_public_id,
  namespaceId: Number(row.namespace_id),
  content: row.content,
  contentType: row.content_type,
  headingPath: row.heading_path ?? [],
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
  private readonly statementTimeoutMs: number;

  constructor(
    private readonly db: Db,
    options: PostgresPassageSearchOptions = {},
  ) {
    const requested = options.statementTimeoutMs ?? DEFAULT_SEARCH_STATEMENT_TIMEOUT_MS;
    this.statementTimeoutMs = Number.isFinite(requested)
      ? Math.min(
          Math.max(Math.round(requested), MIN_SEARCH_STATEMENT_TIMEOUT_MS),
          MAX_SEARCH_STATEMENT_TIMEOUT_MS,
        )
      : DEFAULT_SEARCH_STATEMENT_TIMEOUT_MS;
  }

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
    const namespaceIds = filter.namespaceIds ?? [];
    const departmentIds = filter.departmentIds ?? [];
    if (namespaceIds.length === 0) {
      return [];
    }
    return withTransaction(this.db, async (trx) => {
      // Ranking matches is CPU-bound; parallel workers let a few concurrent
      // keyword queries starve every other request on the same database.
      await sql`
        select
          set_config('statement_timeout', ${`${this.statementTimeoutMs}ms`}, true),
          set_config('max_parallel_workers_per_gather', '0', true)
      `.execute(trx);
      const result = await sql<HitRow>`
        select
          c.id as chunk_id,
          p.id as passage_id,
          p.public_id as passage_public_id,
          d.id as document_id,
          d.public_id as document_public_id,
          d.title as document_title,
          v.id as document_version_id,
          v.public_id as document_version_public_id,
          c.namespace_id,
          p.content,
          p.content_type,
          p.heading_path,
          p.page_start,
          p.page_end,
          p.block_refs,
          c.acl_truncated,
          p.created_at,
          p.token_count,
          greatest(
            ts_rank_cd(c.content_tsv, plainto_tsquery('simple', ${filter.query})),
            similarity(c.content, ${filter.query}),
            word_similarity(${filter.query}, c.content),
            similarity(d.title, ${filter.query}),
            word_similarity(${filter.query}, d.title),
            case when d.title ilike '%' || ${filter.query} || '%' then 1.0 else 0 end,
            case when c.content ilike '%' || ${filter.query} || '%' then 0.01 else 0 end
          ) as score
        from chunks c
        join passages p on p.id = c.passage_id
        join document_versions v on v.id = c.document_version_id
        join documents d on d.id = c.document_id
        where c.org_id = ${filter.orgId}
          and c.namespace_id = any(${namespaceIds}::bigint[])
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
            or c.acl_dept_read && ${departmentIds}::bigint[]
            or c.acl_org
          )
          and (
            c.content_tsv @@ plainto_tsquery('simple', ${filter.query})
            or c.content % ${filter.query}
            or c.content ilike '%' || ${filter.query} || '%'
            or d.title % ${filter.query}
            or d.title ilike '%' || ${filter.query} || '%'
            or word_similarity(${filter.query}, d.title) >= 0.5
          )
        order by score desc, c.id
        limit ${filter.limit}
      `.execute(trx);
      return result.rows.map(hitOf);
    });
  }

  async vector(filter: PassageSearchFilter, embedding: number[]): Promise<PassageHit[]> {
    const namespaceIds = filter.namespaceIds ?? [];
    const departmentIds = filter.departmentIds ?? [];
    if (namespaceIds.length === 0 || filter.profileId === null) {
      return [];
    }
    const vector = JSON.stringify(embedding);
    // Over-fetch ANN candidates so the version/status join still fills `limit`
    // after filtering. Above 1000 the planner drops HNSW for a parallel sort.
    // shortcut: heavy ACL denial can under-fill; raise the factor with care.
    const candidates = Math.min(Math.max(filter.limit * 10, 500), 1_000);
    const minSimilarity =
      filter.minSimilarity !== undefined && filter.minSimilarity !== null && filter.minSimilarity > 0
        ? filter.minSimilarity
        : null;
    const maxDistance = minSimilarity === null ? null : 1 - minSimilarity;
    return withTransaction(this.db, async (trx) => {
      // HNSW must drive the scan; the planner otherwise picks a full scan when
      // every row shares one embedding profile. SET LOCAL keeps it in this trx.
      await sql`
        select
          set_config('statement_timeout', ${`${this.statementTimeoutMs}ms`}, true),
          set_config('random_page_cost', '1.1', true),
          set_config('enable_seqscan', 'off', true),
          set_config('enable_bitmapscan', 'off', true)
      `.execute(trx);
      const result = await sql<HitRow>`
        with candidates as materialized (
          select cv.chunk_id, cv.embedding <=> ${vector}::vector as distance
          from chunk_vectors cv
          join chunks c on c.id = cv.chunk_id and c.profile_id = cv.profile_id
          join passages p on p.id = c.passage_id
          join document_versions v on v.id = c.document_version_id
          join documents d on d.id = c.document_id
          where cv.profile_id = ${filter.profileId}
            and c.org_id = ${filter.orgId}
            and c.namespace_id = any(${namespaceIds}::bigint[])
            and c.status = 'embedded'
            and d.current_version_id = v.id
            and d.status = 'active'
            and v.status = 'active'
            and p.status = 'active'
            and not (c.document_id = any(${filter.deniedDocumentIds}::bigint[]))
            and (
              c.acl_truncated
              or c.visibility = 'space'
              or c.acl_read && ${filter.subjectIds}::bigint[]
              or c.acl_dept_read && ${departmentIds}::bigint[]
              or c.acl_org
            )
            and (
              ${maxDistance}::double precision is null
              or cv.embedding <=> ${vector}::vector <= ${maxDistance}::double precision
            )
          order by cv.embedding <=> ${vector}::vector
          limit ${candidates}
        )
        select
          c.id as chunk_id,
          p.id as passage_id,
          p.public_id as passage_public_id,
          d.id as document_id,
          d.public_id as document_public_id,
          d.title as document_title,
          v.id as document_version_id,
          v.public_id as document_version_public_id,
          c.namespace_id,
          p.content,
          p.content_type,
          p.heading_path,
          p.page_start,
          p.page_end,
          p.block_refs,
          c.acl_truncated,
          p.created_at,
          p.token_count,
          1 - candidates.distance as score
        from candidates
        join chunks c on c.id = candidates.chunk_id
        join passages p on p.id = c.passage_id
        join document_versions v on v.id = c.document_version_id
        join documents d on d.id = c.document_id
        where d.current_version_id = v.id
          and d.status = 'active'
          and v.status = 'active'
          and p.status = 'active'
        order by candidates.distance
        limit ${filter.limit}
      `.execute(trx);
      return result.rows.map(hitOf);
    });
  }
}
