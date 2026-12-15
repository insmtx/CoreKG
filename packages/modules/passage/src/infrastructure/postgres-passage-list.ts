import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { PassageListPage, PassageListPort } from "../application/list-port.js";

interface Row {
  public_id: string;
  section_no: number;
  content: string;
  content_type: string;
  page_start: number | null;
  page_end: number | null;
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
                and coalesce(c.namespace_id, c.space_id) = ${namespaceId}
                and c.document_version_id = ${input.versionId}
            )`;

      const result = await sql<Row>`
        select p.public_id, p.section_no, p.content, p.content_type,
               p.page_start, p.page_end
        from passages p
        where p.org_id = ${input.orgId}
          and coalesce(p.namespace_id, p.space_id) = ${namespaceId}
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
        pageStart: row.page_start,
        pageEnd: row.page_end,
      }));
      return {
        items,
        nextCursor: hasMore ? (items.at(-1)?.publicId ?? null) : null,
      };
    },
  };
}
