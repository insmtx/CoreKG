import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type {
  ListGroupsInput,
  ListTagsInput,
  TagRepository,
  Trx,
} from "../application/ports.js";
import type { Tag, TagGroup, TagTreeNode, TagWithGroup } from "../domain/tag.js";

interface GroupRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  name: string;
  created_at: Date;
}

interface TagRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  group_id: string;
  name: string;
  created_at: Date;
}

interface TagWithGroupRow extends TagRow {
  group_public_id: string;
  group_name: string;
}

const groupOf = (row: GroupRow): TagGroup => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  name: row.name,
  createdAt: row.created_at,
});

const tagOf = (row: TagRow): Tag => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  groupId: Number(row.group_id),
  name: row.name,
  createdAt: row.created_at,
});

export class PostgresTagRepository implements TagRepository {
  constructor(private readonly db: Db) {}

  async listGroups(input: ListGroupsInput): Promise<TagGroup[]> {
    const keyword = input.name?.trim() ?? "";
    const result = await sql<GroupRow>`
      select * from tag_groups
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and status = 'active'
        ${keyword === "" ? sql`` : sql`and name ilike ${`%${keyword}%`}`}
      order by created_at asc, id asc
      limit ${input.limit} offset ${input.offset}
    `.execute(this.db);
    return result.rows.map(groupOf);
  }

  async listActiveGroups(
    orgId: number,
    namespaceId: number,
    trx?: Trx,
  ): Promise<TagGroup[]> {
    const result = await sql<GroupRow>`
      select * from tag_groups
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and status = 'active'
      order by created_at asc, id asc
    `.execute(trx ?? this.db);
    return result.rows.map(groupOf);
  }

  async countGroups(orgId: number, namespaceId: number, name?: string): Promise<number> {
    const keyword = name?.trim() ?? "";
    const result = await sql<{ total: string }>`
      select count(*)::text as total from tag_groups
      where org_id = ${orgId} and namespace_id = ${namespaceId} and status = 'active'
        ${keyword === "" ? sql`` : sql`and name ilike ${`%${keyword}%`}`}
    `.execute(this.db);
    return Number(result.rows[0]?.total ?? 0);
  }

  async findGroup(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<TagGroup | undefined> {
    const result = await sql<GroupRow>`
      select * from tag_groups
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and public_id = ${publicId} and status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : groupOf(row);
  }

  async createGroup(
    orgId: number,
    namespaceId: number,
    createdBy: number,
    name: string,
  ): Promise<TagGroup> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<GroupRow>`
        insert into tag_groups (public_id, org_id, namespace_id, name, created_by)
        values (${publicId}, ${orgId}, ${namespaceId}, ${name}, ${createdBy})
        on conflict (public_id) do nothing
        returning *
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : groupOf(row);
    });
  }

  async createGroupIn(
    trx: Trx,
    orgId: number,
    namespaceId: number,
    createdBy: number,
    name: string,
  ): Promise<TagGroup> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<GroupRow>`
        insert into tag_groups (public_id, org_id, namespace_id, name, created_by)
        values (${publicId}, ${orgId}, ${namespaceId}, ${name}, ${createdBy})
        on conflict (public_id) do nothing
        returning *
      `.execute(trx);
      const row = result.rows[0];
      return row === undefined ? undefined : groupOf(row);
    });
  }

  async renameGroup(
    orgId: number,
    namespaceId: number,
    id: number,
    name: string,
  ): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update tag_groups set name = ${name}, updated_at = now()
      where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
        and status = 'active'
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  /** Hard delete; the FK cascade removes its tags and document attachments. */
  async deleteGroup(
    orgId: number,
    namespaceId: number,
    id: number,
  ): Promise<boolean> {
    const result = await sql<{ id: string }>`
      delete from tag_groups
      where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async listTags(input: ListTagsInput): Promise<TagWithGroup[]> {
    const keyword = input.name?.trim() ?? "";
    const result = await sql<TagWithGroupRow>`
      select t.*, g.public_id as group_public_id, g.name as group_name
      from tags t
      join tag_groups g on g.id = t.group_id and g.namespace_id = t.namespace_id
      where t.org_id = ${input.orgId} and t.namespace_id = ${input.namespaceId}
        and t.status = 'active'
        ${keyword === "" ? sql`` : sql`and t.name ilike ${`%${keyword}%`}`}
        ${input.groupId === undefined ? sql`` : sql`and t.group_id = ${input.groupId}`}
      order by t.created_at asc, t.id asc
      limit ${input.limit} offset ${input.offset}
    `.execute(this.db);
    return result.rows.map((row) => ({
      ...tagOf(row),
      groupPublicId: row.group_public_id,
      groupName: row.group_name,
    }));
  }

  async listActiveTags(
    orgId: number,
    namespaceId: number,
    trx?: Trx,
  ): Promise<Tag[]> {
    const result = await sql<TagRow>`
      select * from tags
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and status = 'active'
      order by created_at asc, id asc
    `.execute(trx ?? this.db);
    return result.rows.map(tagOf);
  }

  async countTags(
    orgId: number,
    namespaceId: number,
    name?: string,
    groupId?: number,
  ): Promise<number> {
    const keyword = name?.trim() ?? "";
    const result = await sql<{ total: string }>`
      select count(*)::text as total from tags t
      where t.org_id = ${orgId} and t.namespace_id = ${namespaceId}
        and t.status = 'active'
        ${keyword === "" ? sql`` : sql`and t.name ilike ${`%${keyword}%`}`}
        ${groupId === undefined ? sql`` : sql`and t.group_id = ${groupId}`}
    `.execute(this.db);
    return Number(result.rows[0]?.total ?? 0);
  }

  async findTag(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<Tag | undefined> {
    const result = await sql<TagRow>`
      select * from tags
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and public_id = ${publicId} and status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : tagOf(row);
  }

  async findTagWithGroup(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<TagWithGroup | undefined> {
    const result = await sql<TagWithGroupRow>`
      select t.*, g.public_id as group_public_id, g.name as group_name
      from tags t
      join tag_groups g on g.id = t.group_id and g.namespace_id = t.namespace_id
      where t.org_id = ${orgId} and t.namespace_id = ${namespaceId}
        and t.public_id = ${publicId} and t.status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : { ...tagOf(row), groupPublicId: row.group_public_id, groupName: row.group_name };
  }

  async createTag(
    orgId: number,
    namespaceId: number,
    createdBy: number,
    groupId: number,
    name: string,
  ): Promise<Tag> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<TagRow>`
        insert into tags (public_id, org_id, namespace_id, group_id, name, created_by)
        values (${publicId}, ${orgId}, ${namespaceId}, ${groupId}, ${name}, ${createdBy})
        on conflict (public_id) do nothing
        returning *
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : tagOf(row);
    });
  }

  async createTagIn(
    trx: Trx,
    orgId: number,
    namespaceId: number,
    createdBy: number,
    groupId: number,
    name: string,
  ): Promise<Tag> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<TagRow>`
        insert into tags (public_id, org_id, namespace_id, group_id, name, created_by)
        values (${publicId}, ${orgId}, ${namespaceId}, ${groupId}, ${name}, ${createdBy})
        on conflict (public_id) do nothing
        returning *
      `.execute(trx);
      const row = result.rows[0];
      return row === undefined ? undefined : tagOf(row);
    });
  }

  async updateTag(
    orgId: number,
    namespaceId: number,
    id: number,
    patch: { name: string; groupId: number },
  ): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update tags set name = ${patch.name}, group_id = ${patch.groupId}, updated_at = now()
      where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
        and status = 'active'
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async deleteTag(orgId: number, namespaceId: number, id: number): Promise<boolean> {
    const result = await sql<{ id: string }>`
      delete from tags
      where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async tree(orgId: number, namespaceId: number): Promise<TagTreeNode[]> {
    const result = await sql<TagRow & {
      group_public_id: string;
      group_name: string;
      group_created_at: Date;
    }>`
      select t.*, g.public_id as group_public_id, g.name as group_name,
             g.created_at as group_created_at
      from tags t
      join tag_groups g on g.id = t.group_id and g.namespace_id = t.namespace_id
      where t.org_id = ${orgId} and t.namespace_id = ${namespaceId}
        and t.status = 'active' and g.status = 'active'
      order by g.created_at asc, g.name asc, t.name asc
    `.execute(this.db);
    const nodes = new Map<string, TagTreeNode>();
    for (const row of result.rows) {
      let node = nodes.get(row.group_public_id);
      if (node === undefined) {
        node = {
          group: {
            id: Number(row.group_id),
            publicId: row.group_public_id,
            orgId: Number(row.org_id),
            namespaceId: Number(row.namespace_id),
            name: row.group_name,
            createdAt: row.group_created_at,
          },
          tags: [],
        };
        nodes.set(row.group_public_id, node);
      }
      node.tags.push(tagOf(row));
    }
    return [...nodes.values()];
  }

  /** Resolves tag public ids inside one namespace; unknown ids are absent. */
  async resolveTagIds(
    orgId: number,
    namespaceId: number,
    publicIds: string[],
  ): Promise<Tag[]> {
    if (publicIds.length === 0) {
      return [];
    }
    const result = await sql<TagRow>`
      select * from tags
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and public_id = any(${publicIds}::varchar[]) and status = 'active'
    `.execute(this.db);
    return result.rows.map(tagOf);
  }

  async tagsOfDocuments(
    orgId: number,
    documentIds: number[],
  ): Promise<Map<number, Tag[]>> {
    const grouped = new Map<number, Tag[]>();
    if (documentIds.length === 0) {
      return grouped;
    }
    const result = await sql<TagRow & { document_id: string }>`
      select t.*, dt.document_id
      from document_tags dt
      join tags t on t.id = dt.tag_id
      join documents d on d.id = dt.document_id
      where dt.org_id = ${orgId}
        and dt.document_id = any(${documentIds}::bigint[])
        and t.status = 'active'
        and t.namespace_id = d.namespace_id
      order by t.name asc
    `.execute(this.db);
    for (const row of result.rows) {
      const documentId = Number(row.document_id);
      const list = grouped.get(documentId) ?? [];
      list.push(tagOf(row));
      grouped.set(documentId, list);
    }
    return grouped;
  }

  /** Replaces a document's tags; only tags in the document's namespace attach. */
  async replaceDocumentTags(
    trx: Trx,
    orgId: number,
    namespaceId: number,
    documentId: number,
    tagIds: number[],
  ): Promise<void> {
    await sql`
      delete from document_tags
      where org_id = ${orgId} and document_id = ${documentId}
        and not (tag_id = any(${tagIds}::bigint[]))
    `.execute(trx);
    if (tagIds.length === 0) {
      return;
    }
    await sql`
      insert into document_tags (org_id, document_id, tag_id)
      select ${orgId}, d.id, t.id
      from documents d
      join tags t on t.id = any(${tagIds}::bigint[])
      where d.id = ${documentId} and d.org_id = ${orgId}
        and d.namespace_id = ${namespaceId}
        and t.org_id = ${orgId} and t.namespace_id = ${namespaceId}
        and t.status = 'active'
      on conflict (document_id, tag_id) do nothing
    `.execute(trx);
  }
}
