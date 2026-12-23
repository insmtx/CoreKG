import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  ChunkListPage,
  ChunkListItem,
  PassageListPage,
  PassageListPort,
} from "../application/list-port.js";

interface Row {
  public_id: string;
  section_no: number;
  content: string;
  content_type: string;
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
}

interface ChunkRow {
  public_id: string;
  passage_public_id: string;
  sequence: number;
  content: string;
  content_type: string;
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
  token_count: number;
}

export function createPassageList(db: Db): PassageListPort {
  return {
    async listByVersion(input): Promise<PassageListPage> {
      const namespaceId = input.namespaceId;
      // The cursor is the last returned public id; it resolves back to the
      // (section_no, id) position without exposing the auto-increment id.
      const after =
        input.cursor === undefined
          ? sql`true`
          : sql`(p.section_no, p.id) > (
              select c.section_no, c.id from passages c
              where c.public_id = ${input.cursor}
                and c.org_id = ${input.orgId}
                and c.namespace_id = ${namespaceId}
                and c.document_version_id = ${input.versionId}
            )`;

      const result = await sql<Row>`
        select p.public_id, p.section_no, p.content, p.content_type,
               p.heading_path, p.page_start, p.page_end
        from passages p
        where p.org_id = ${input.orgId}
          and p.namespace_id = ${namespaceId}
          and p.document_version_id = ${input.versionId}
          and p.status = 'active'
          and ${after}
        order by p.section_no, p.id
        limit ${input.limit + 1}
      `.execute(db);

      const rows = result.rows;
      const hasMore = rows.length > input.limit;
      const items = (hasMore ? rows.slice(0, input.limit) : rows).map((row) => ({
        publicId: row.public_id,
        sectionNo: row.section_no,
        content: row.content,
        contentType: row.content_type,
        headingPath: row.heading_path ?? [],
        pageStart: row.page_start,
        pageEnd: row.page_end,
      }));
      return {
        items,
        nextCursor: hasMore ? (items.at(-1)?.publicId ?? null) : null,
      };
    },

    async listChunksByVersion(input): Promise<ChunkListPage> {
      const after =
        input.cursor === undefined
          ? sql`true`
          : sql`c.id > (
              select cur.id from chunks cur
              where cur.public_id = ${input.cursor}
                and cur.org_id = ${input.orgId}
                and cur.namespace_id = ${input.namespaceId}
                and cur.document_version_id = ${input.versionId}
            )`;
      const chunkFilter =
        input.chunkPublicId === undefined
          ? sql`true`
          : sql`c.public_id = ${input.chunkPublicId}`;
      const result = await sql<ChunkRow>`
        select c.public_id, p.public_id as passage_public_id, c.sequence,
               c.content, p.content_type, p.heading_path,
               p.page_start, p.page_end, c.token_count
        from chunks c
        join passages p on p.id = c.passage_id
        where c.org_id = ${input.orgId}
          and c.namespace_id = ${input.namespaceId}
          and c.document_version_id = ${input.versionId}
          and c.status in ('embedded', 'lexical')
          and p.status = 'active'
          and ${chunkFilter}
          and ${after}
        order by c.id
        limit ${input.limit + 1}
      `.execute(db);
      const rows = result.rows;
      const hasMore = rows.length > input.limit;
      const items: ChunkListItem[] = (hasMore ? rows.slice(0, input.limit) : rows).map(
        (row) => ({
          publicId: row.public_id,
          passagePublicId: row.passage_public_id,
          sequence: row.sequence,
          content: row.content,
          contentType: row.content_type,
          headingPath: row.heading_path ?? [],
          pageStart: row.page_start,
          pageEnd: row.page_end,
          tokenCount: row.token_count,
        }),
      );
      return {
        items,
        nextCursor: hasMore ? (items.at(-1)?.publicId ?? null) : null,
      };
    },
  };
}
