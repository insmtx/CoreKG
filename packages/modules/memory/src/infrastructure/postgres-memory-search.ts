import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { MemoryItem } from "../domain/memory.js";
import type {
  Executor,
  MemorySearchPort,
  MemorySearchScope,
  SearchListInput,
  SearchRecallInput,
} from "../application/ports.js";
import {
  ITEM_COLUMNS,
  itemOf,
  type ItemRow,
} from "./postgres-memory.repository.js";

/**
 * Qualified OR over (scope identity, sensitivity levels). A flat scope x levels
 * cross-product would leak confidential rows from a namespace the caller can
 * only read at lower levels, so every branch carries its own level list.
 */
const searchScopes = (scopes: MemorySearchScope[]) =>
  sql.join(
    scopes.map((entry) => sql`(
      scope_type = ${entry.scope.scopeType} and namespace_id = ${entry.scope.namespaceId}
      and subject_user_id is not distinct from ${entry.scope.subjectUserId}
      and subject_agent_id is not distinct from ${entry.scope.subjectAgentId}
      and sensitivity = any(${sql.val(entry.sensitivityLevels)}::varchar[])
    )`),
    sql` or `,
  );

/**
 * Read-side search over the authoritative `memory_items` current view:
 * status, org, scope identity and sensitivity are all pushed into SQL
 * (design §10.3: filter before ranking, never fetch-then-filter).
 */
export class PostgresMemorySearch implements MemorySearchPort {
  constructor(readonly db: Db) {}

  async recall(
    executor: Executor,
    input: SearchRecallInput,
  ): Promise<Array<{ item: MemoryItem; score: number }>> {
    if (input.scopes.length === 0) return [];
    const query = sql`plainto_tsquery('simple', ${input.query})`;
    const rows = await sql<ItemRow & { score: string }>`
      select ${sql.raw(ITEM_COLUMNS)},
        greatest(
          coalesce(ts_rank(content_tsv, ${query}), 0),
          similarity(content, ${input.query})
        ) as score
      from memory_items
      where org_id = ${input.orgId} and status = 'active'
        and (${searchScopes(input.scopes)})
        and (content_tsv @@ ${query} or similarity(content, ${input.query}) >= 0.3)
        ${input.memoryTypes === undefined
          ? sql``
          : sql`and memory_type = any(${sql.val(input.memoryTypes)}::varchar[])`}
      order by score desc, id desc
      limit ${input.limit}
    `.execute(executor);
    return rows.rows.map((row) => ({ item: itemOf(row), score: Number(row.score) }));
  }

  async list(executor: Executor, input: SearchListInput): Promise<MemoryItem[]> {
    if (input.scopes.length === 0) return [];
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where org_id = ${input.orgId} and status = 'active'
        and (${searchScopes(input.scopes)})
        ${input.memoryTypes === undefined
          ? sql``
          : sql`and memory_type = any(${sql.val(input.memoryTypes)}::varchar[])`}
      order by id desc
      limit ${input.limit} offset ${input.offset}
    `.execute(executor);
    return rows.rows.map(itemOf);
  }

  async fetchByIds(
    executor: Executor,
    input: { orgId: number; memoryIds: number[]; scopes: MemorySearchScope[] },
  ): Promise<MemoryItem[]> {
    if (input.memoryIds.length === 0 || input.scopes.length === 0) return [];
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where org_id = ${input.orgId} and status = 'active'
        and id = any(${sql.val(input.memoryIds)}::bigint[])
        and (${searchScopes(input.scopes)})
    `.execute(executor);
    return rows.rows.map(itemOf);
  }

  /** Stats-only write: no updated_at bump, so version history stays honest. */
  async touch(executor: Executor, orgId: number, memoryIds: number[]): Promise<void> {
    if (memoryIds.length === 0) return;
    await sql`
      update memory_items
      set last_accessed_at = now(), access_count = access_count + 1
      where org_id = ${orgId} and id = any(${sql.val(memoryIds)}::bigint[])
    `.execute(executor);
  }
}
