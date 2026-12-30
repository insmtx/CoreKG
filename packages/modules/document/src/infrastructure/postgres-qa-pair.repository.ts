import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { QaPair } from "../domain/qa-pair.js";
import type { QaPairListFilter, QaPairRepository, Trx } from "../application/ports.js";

interface QaPairRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  parent_id: string | null;
  question: string;
  answer: string;
  source_from: string;
  source_document_public_id: string | null;
  source_sheet_public_id: string | null;
  source_row: number | null;
  status: QaPair["status"];
  created_at: Date;
  updated_at: Date;
}

const COLUMNS =
  "id, public_id, org_id, namespace_id, parent_id, question, answer, source_from, source_document_public_id, source_sheet_public_id, source_row, status, created_at, updated_at";

function pairOf(row: QaPairRow): QaPair {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    parentId: row.parent_id === null ? null : Number(row.parent_id),
    question: row.question,
    answer: row.answer,
    sourceFrom: row.source_from,
    sourceDocumentPublicId: row.source_document_public_id,
    sourceSheetPublicId: row.source_sheet_public_id,
    sourceRow: row.source_row === null ? null : Number(row.source_row),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresQaPairRepository implements QaPairRepository {
  constructor(private readonly db: Db) {}

  async list(
    orgId: number,
    namespaceId: number,
    filter: QaPairListFilter,
  ): Promise<{ items: QaPair[]; total: number }> {
    const keyword = filter.q === undefined ? undefined : `%${filter.q.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    const where = sql`
      org_id = ${orgId} and namespace_id = ${namespaceId} and parent_id is null
      ${keyword === undefined ? sql`` : sql`and question ilike ${keyword}`}
    `;
    const rows = await sql<QaPairRow>`
      select ${sql.raw(COLUMNS)} from qa_pairs
      where ${where}
      order by updated_at desc, id desc
      offset ${filter.offset} limit ${filter.limit}
    `.execute(this.db);
    const total = await sql<{ count: string }>`
      select count(*)::text as count from qa_pairs where ${where}
    `.execute(this.db);
    return { items: rows.rows.map(pairOf), total: Number(total.rows[0]?.count ?? 0) };
  }

  async listMainQuestions(orgId: number, namespaceId: number): Promise<string[]> {
    const rows = await sql<{ question: string }>`
      select question from qa_pairs
      where org_id = ${orgId} and namespace_id = ${namespaceId} and parent_id is null
      order by id asc
    `.execute(this.db);
    return rows.rows.map((row) => row.question);
  }

  async children(orgId: number, parentIds: number[]): Promise<QaPair[]> {
    if (parentIds.length === 0) {
      return [];
    }
    const rows = await sql<QaPairRow>`
      select ${sql.raw(COLUMNS)} from qa_pairs
      where org_id = ${orgId} and parent_id = any(${sql.val(parentIds)}::bigint[])
      order by id asc
    `.execute(this.db);
    return rows.rows.map(pairOf);
  }

  async findByPublicId(orgId: number, publicId: string): Promise<QaPair | undefined> {
    const rows = await sql<QaPairRow>`
      select ${sql.raw(COLUMNS)} from qa_pairs
      where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    const row = rows.rows[0];
    return row === undefined ? undefined : pairOf(row);
  }

  async create(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      parentId: number | null;
      question: string;
      answer: string;
      sourceFrom: string;
      sourceDocumentPublicId?: string | null | undefined;
      sourceSheetPublicId?: string | null | undefined;
      sourceRow?: number | null | undefined;
      createdBy: number;
    },
  ): Promise<QaPair> {
    const rows = await sql<QaPairRow>`
      insert into qa_pairs
        (public_id, org_id, namespace_id, parent_id, question, answer, source_from,
         source_document_public_id, source_sheet_public_id, source_row, created_by)
      values
        (${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.parentId},
         ${input.question}, ${input.answer}, ${input.sourceFrom},
         ${input.sourceDocumentPublicId ?? null}, ${input.sourceSheetPublicId ?? null},
         ${input.sourceRow ?? null}, ${input.createdBy})
      returning ${sql.raw(COLUMNS)}
    `.execute(trx);
    return pairOf(rows.rows[0] as QaPairRow);
  }

  async update(
    trx: Trx,
    input: {
      id: number;
      question?: string;
      answer?: string;
      status?: QaPair["status"];
    },
  ): Promise<QaPair> {
    const rows = await sql<QaPairRow>`
      update qa_pairs set
        question = coalesce(${input.question ?? null}, question),
        answer = coalesce(${input.answer ?? null}, answer),
        status = coalesce(${input.status ?? null}, status),
        updated_at = now()
      where id = ${input.id}
      returning ${sql.raw(COLUMNS)}
    `.execute(trx);
    return pairOf(rows.rows[0] as QaPairRow);
  }

  async delete(trx: Trx, id: number): Promise<void> {
    await sql`delete from qa_pairs where id = ${id}`.execute(trx);
  }

  async setEnabled(input: {
    orgId: number;
    publicIds: string[];
    enabled: boolean;
  }): Promise<number> {
    if (input.publicIds.length === 0) {
      return 0;
    }
    const rows = await sql<{ id: string }>`
      update qa_pairs set status = ${input.enabled ? "active" : "disabled"}, updated_at = now()
      where org_id = ${input.orgId} and public_id = any(${sql.val(input.publicIds)}::varchar[])
      returning id
    `.execute(this.db);
    return rows.rows.length;
  }
}
