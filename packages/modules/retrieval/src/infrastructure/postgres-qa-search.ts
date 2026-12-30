import { sql } from "kysely";
import { withTransaction, type Db } from "@corekg/framework";
import type { QaHit, QaSearchPort } from "../application/ports.js";

interface QaRow {
  public_id: string;
  namespace_id: string;
  question: string;
  answer: string;
  created_at: Date;
  source_document_public_id: string | null;
  source_sheet_public_id: string | null;
  source_row: number | null;
  score: number | string;
}

const SEARCH_STATEMENT_TIMEOUT = "2000ms";
const PUNCTUATION = "'[[:space:][:punct:]，。？！；：、“”‘’（）《》【】的]'";

/**
 * Read model over `qa_pairs` for the retrieval engine. Child rows are
 * alternative phrasings, so a match on either the main or a child question
 * returns the main row's answer.
 */
export class PostgresQaSearch implements QaSearchPort {
  constructor(private readonly db: Db) {}

  async search(filter: {
    orgId: number;
    namespaceIds: number[];
    query: string;
    limit: number;
  }): Promise<QaHit[]> {
    if (filter.namespaceIds.length === 0) {
      return [];
    }
    return withTransaction(this.db, async (trx) => {
      await sql`
        select set_config('statement_timeout', ${SEARCH_STATEMENT_TIMEOUT}, true)
      `.execute(trx);
      const normalizedQuestion = sql`regexp_replace(lower(${sql.raw("q.question")}), ${sql.raw(PUNCTUATION)}, '', 'g')`;
      const normalizedQuery = sql`regexp_replace(lower(${filter.query}), ${sql.raw(PUNCTUATION)}, '', 'g')`;
      const result = await sql<QaRow>`
        select
          m.public_id,
          m.namespace_id as namespace_id,
          m.question,
          m.answer,
          m.created_at,
          m.source_document_public_id,
          m.source_sheet_public_id,
          m.source_row,
          max(
            greatest(
              case
                when nullif(${normalizedQuery}, '') is not null
                  and ${normalizedQuestion} = ${normalizedQuery} then 1.0
                else 0.0
              end,
              ts_rank_cd(
                to_tsvector('simple', q.question),
                plainto_tsquery('simple', ${filter.query})
              ),
              similarity(q.question, ${filter.query})
            )
          ) as score
        from qa_pairs q
        join qa_pairs m on m.id = coalesce(q.parent_id, q.id)
        where q.org_id = ${filter.orgId}
          and q.namespace_id = any(${filter.namespaceIds}::bigint[])
          and q.status = 'active'
          and m.status = 'active'
          and (
            to_tsvector('simple', q.question) @@ plainto_tsquery('simple', ${filter.query})
            or q.question % ${filter.query}
            or q.question ilike '%' || ${filter.query} || '%'
            or (
              nullif(${normalizedQuery}, '') is not null
              and ${normalizedQuestion} like '%' || ${normalizedQuery} || '%'
            )
          )
        group by m.id, m.public_id, m.namespace_id, m.question, m.answer, m.created_at,
          m.source_document_public_id, m.source_sheet_public_id, m.source_row
        order by score desc, m.id
        limit ${filter.limit}
      `.execute(trx);
      return result.rows.map((row) => ({
        publicId: row.public_id,
        namespaceId: Number(row.namespace_id),
        question: row.question,
        answer: row.answer,
        createdAt: row.created_at,
        score: Number(row.score),
        ...(row.source_document_public_id === null
          ? {}
          : { sourceDocumentPublicId: row.source_document_public_id }),
        ...(row.source_sheet_public_id === null
          ? {}
          : { sourceSheetPublicId: row.source_sheet_public_id }),
        ...(row.source_row === null ? {} : { sourceRow: Number(row.source_row) }),
      }));
    });
  }
}
