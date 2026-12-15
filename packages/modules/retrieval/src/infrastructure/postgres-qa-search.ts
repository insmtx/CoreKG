import { sql } from "kysely";
import { withTransaction, type Db } from "@corekg/framework";
import type { QaHit, QaSearchPort } from "../application/ports.js";

interface QaRow {
  public_id: string;
  namespace_id: string;
  question: string;
  answer: string;
  created_at: Date;
  score: number | string;
}

const SEARCH_STATEMENT_TIMEOUT = "2000ms";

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
      const result = await sql<QaRow>`
        select
          m.public_id,
          coalesce(m.namespace_id, m.space_id) as namespace_id,
          m.question,
          m.answer,
          m.created_at,
          max(
            greatest(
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
          and coalesce(q.namespace_id, q.space_id) = any(${filter.namespaceIds}::bigint[])
          and q.status = 'active'
          and m.status = 'active'
          and (
            to_tsvector('simple', q.question) @@ plainto_tsquery('simple', ${filter.query})
            or q.question % ${filter.query}
            or q.question ilike '%' || ${filter.query} || '%'
          )
        group by m.id, m.public_id, coalesce(m.namespace_id, m.space_id), m.question, m.answer, m.created_at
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
      }));
    });
  }
}
