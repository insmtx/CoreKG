import { sql, type Transaction } from "kysely";
import { withPublicIdRetry, type Database, type Db } from "@corekg/framework";
import type {
  LexiconRepository,
  ListLexiconInput,
  NewLexiconGroup,
  UpdateLexiconGroup,
} from "../application/ports.js";
import type { LexiconEntry, LexiconKind, SynonymGroup } from "../domain/lexicon.js";

interface EntryRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  kind: LexiconKind;
  word: string;
  description: string;
  parent_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const entryOf = (row: EntryRow): LexiconEntry => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  kind: row.kind,
  word: row.word,
  description: row.description,
  parentId: row.parent_id === null ? null : Number(row.parent_id),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

async function childrenOf(
  db: Db,
  namespaceId: number,
  parentIds: number[],
): Promise<Map<number, LexiconEntry[]>> {
  const grouped = new Map<number, LexiconEntry[]>();
  if (parentIds.length === 0) {
    return grouped;
  }
  const result = await sql<EntryRow>`
    select * from lexicon_entries
    where namespace_id = ${namespaceId}
      and parent_id = any(${parentIds}) and status = 'active'
    order by word asc
  `.execute(db);
  for (const row of result.rows) {
    const parentId = Number(row.parent_id);
    const list = grouped.get(parentId) ?? [];
    list.push(entryOf(row));
    grouped.set(parentId, list);
  }
  return grouped;
}

async function groupsOf(
  db: Db,
  namespaceId: number,
  rows: EntryRow[],
): Promise<SynonymGroup[]> {
  const children = await childrenOf(
    db,
    namespaceId,
    rows.map((row) => Number(row.id)),
  );
  return rows.map((row) => ({
    ...entryOf(row),
    children: children.get(Number(row.id)) ?? [],
  }));
}

export class PostgresLexiconRepository implements LexiconRepository {
  constructor(private readonly db: Db) {}

  async list(input: ListLexiconInput): Promise<SynonymGroup[]> {
    const keyword = input.word?.trim() ?? "";
    const result = await sql<EntryRow>`
      select * from lexicon_entries
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and kind = ${input.kind}
        and parent_id is null and status = 'active'
        ${keyword === "" ? sql`` : sql`and word ilike ${`%${keyword}%`}`}
      order by updated_at desc, id desc
      limit ${input.limit} offset ${input.offset}
    `.execute(this.db);
    return groupsOf(this.db, input.namespaceId, result.rows);
  }

  async count(
    orgId: number,
    namespaceId: number,
    kind: LexiconKind,
    word?: string,
  ): Promise<number> {
    const keyword = word?.trim() ?? "";
    const result = await sql<{ total: string }>`
      select count(*)::text as total from lexicon_entries
      where org_id = ${orgId} and namespace_id = ${namespaceId} and kind = ${kind}
        and parent_id is null and status = 'active'
        ${keyword === "" ? sql`` : sql`and word ilike ${`%${keyword}%`}`}
    `.execute(this.db);
    return Number(result.rows[0]?.total ?? 0);
  }

  async findGroup(
    orgId: number,
    namespaceId: number,
    kind: LexiconKind,
    publicId: string,
  ): Promise<SynonymGroup | undefined> {
    const result = await sql<EntryRow>`
      select * from lexicon_entries
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and kind = ${kind} and public_id = ${publicId}
        and parent_id is null and status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return (await groupsOf(this.db, namespaceId, [row]))[0];
  }

  async create(input: NewLexiconGroup): Promise<SynonymGroup> {
    return this.db.transaction().execute((trx) => this.insertGroup(trx, input));
  }

  async createMany(inputs: NewLexiconGroup[]): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      for (const input of inputs) {
        await this.insertGroup(trx, input);
      }
      return inputs.length;
    });
  }

  private async insertGroup(
    trx: Transaction<Database>,
    input: NewLexiconGroup,
  ): Promise<SynonymGroup> {
    const root = await withPublicIdRetry(async (publicId) => {
      const result = await sql<EntryRow>`
        insert into lexicon_entries
          (public_id, org_id, namespace_id, kind, word, description, created_by)
        values
          (${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.kind},
           ${input.word}, ${input.description}, ${input.createdBy})
        on conflict (public_id) do nothing
        returning *
      `.execute(trx);
      return result.rows[0] === undefined ? undefined : entryOf(result.rows[0]);
    });
    const children: LexiconEntry[] = [];
    for (const word of input.children) {
      const child = await withPublicIdRetry(async (publicId) => {
        const result = await sql<EntryRow>`
          insert into lexicon_entries
            (public_id, org_id, namespace_id, kind, word, description, parent_id, created_by)
          values
            (${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.kind},
             ${word}, '', ${root.id}, ${input.createdBy})
          on conflict (public_id) do nothing
          returning *
        `.execute(trx);
        return result.rows[0] === undefined ? undefined : entryOf(result.rows[0]);
      });
      children.push(child);
    }
    return { ...root, children };
  }

  async update(
    orgId: number,
    namespaceId: number,
    kind: LexiconKind,
    id: number,
    patch: UpdateLexiconGroup,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      await sql`
        update lexicon_entries set status = 'deleted', updated_at = now()
        where namespace_id = ${namespaceId}
          and parent_id = ${id} and status = 'active'
      `.execute(trx);
      const updated = await sql<EntryRow>`
        update lexicon_entries
        set word = ${patch.word}, description = ${patch.description}, updated_at = now()
        where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
          and kind = ${kind}
          and parent_id is null and status = 'active'
        returning *
      `.execute(trx);
      const row = updated.rows[0];
      if (row === undefined) {
        return false;
      }
      for (const word of patch.children) {
        await withPublicIdRetry(async (publicId) => {
          const result = await sql<EntryRow>`
            insert into lexicon_entries
              (public_id, org_id, namespace_id, kind, word, description, parent_id)
            values
              (${publicId}, ${orgId}, ${namespaceId}, ${kind}, ${word}, '', ${id})
            on conflict (public_id) do nothing
            returning *
          `.execute(trx);
          return result.rows[0] === undefined ? undefined : entryOf(result.rows[0]);
        });
      }
      return true;
    });
  }

  async remove(
    orgId: number,
    namespaceId: number,
    kind: LexiconKind,
    id: number,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const removed = await sql<{ id: string }>`
        update lexicon_entries set status = 'deleted', updated_at = now()
        where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
          and kind = ${kind}
          and parent_id is null and status = 'active'
        returning id
      `.execute(trx);
      if (removed.rows.length === 0) {
        return false;
      }
      await sql`
        update lexicon_entries set status = 'deleted', updated_at = now()
        where namespace_id = ${namespaceId}
          and parent_id = ${id} and status = 'active'
      `.execute(trx);
      return true;
    });
  }

  /** Every active entry in one namespace, so one query can rewrite a whole question. */
  async allActive(orgId: number, namespaceId: number): Promise<LexiconEntry[]> {
    const result = await sql<EntryRow>`
      select * from lexicon_entries
      where org_id = ${orgId} and namespace_id = ${namespaceId} and status = 'active'
      order by length(word) desc
    `.execute(this.db);
    return result.rows.map(entryOf);
  }
}
