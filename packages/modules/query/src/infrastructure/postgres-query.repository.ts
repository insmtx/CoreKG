import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  Executor,
  NewQuerySource,
  QueryRepository,
  QuerySource,
  QuerySourceKey,
  QuerySourceStatus,
  Trx,
} from "../application/ports.js";
import type { QuerySourceKind } from "../domain/query.js";

interface SourceRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  source_kind: string;
  owner_module: string;
  owner_key: string;
  display_name: string | null;
  capabilities: unknown;
  status: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

/** display_name is nullable in SQL but a plain string in the DTO. */
export const sourceOf = (row: SourceRow): QuerySource => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  sourceKind: row.source_kind as QuerySourceKind,
  ownerModule: row.owner_module,
  ownerKey: row.owner_key,
  displayName: row.display_name ?? "",
  capabilities: (row.capabilities ?? {}) as Record<string, unknown>,
  status: row.status as QuerySourceStatus,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const SOURCE_COLUMNS = `
  id, public_id, org_id, namespace_id, source_kind, owner_module, owner_key,
  display_name, capabilities, status, created_by, created_at, updated_at`;

export class PostgresQueryRepository implements QueryRepository {
  constructor(readonly db: Db) {}

  async findActiveByKey(executor: Executor, key: QuerySourceKey): Promise<QuerySource | null> {
    const rows = await sql<SourceRow>`
      select ${sql.raw(SOURCE_COLUMNS)} from query_sources
      where org_id = ${key.orgId} and namespace_id = ${key.namespaceId}
        and source_kind = ${key.sourceKind} and owner_module = ${key.ownerModule}
        and owner_key = ${key.ownerKey} and status = 'active'
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : sourceOf(rows.rows[0]);
  }

  async findByPublicId(
    executor: Executor,
    input: { orgId: number; namespaceId: number; publicId: string },
  ): Promise<QuerySource | null> {
    const rows = await sql<SourceRow>`
      select ${sql.raw(SOURCE_COLUMNS)} from query_sources
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and public_id = ${input.publicId}
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : sourceOf(rows.rows[0]);
  }

  async insert(trx: Trx, input: NewQuerySource): Promise<QuerySource> {
    const rows = await sql<SourceRow>`
      insert into query_sources (
        public_id, org_id, namespace_id, source_kind, owner_module, owner_key,
        display_name, capabilities, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.sourceKind},
        ${input.ownerModule}, ${input.ownerKey}, ${input.displayName},
        ${JSON.stringify(input.capabilities)}::jsonb, ${input.createdBy}
      )
      returning ${sql.raw(SOURCE_COLUMNS)}
    `.execute(trx);
    return sourceOf(rows.rows[0]!);
  }

  async updateActive(
    trx: Trx,
    id: number,
    patch: { displayName: string; capabilities: Record<string, unknown>; now: Date },
  ): Promise<QuerySource> {
    const rows = await sql<SourceRow>`
      update query_sources
      set display_name = ${patch.displayName},
          capabilities = ${JSON.stringify(patch.capabilities)}::jsonb,
          status = 'active',
          updated_at = ${patch.now}
      where id = ${id}
      returning ${sql.raw(SOURCE_COLUMNS)}
    `.execute(trx);
    return sourceOf(rows.rows[0]!);
  }

  async setStatus(trx: Trx, id: number, status: QuerySourceStatus): Promise<void> {
    await sql`
      update query_sources set status = ${status}, updated_at = now() where id = ${id}
    `.execute(trx);
  }

  async list(
    executor: Executor,
    input: { orgId: number; namespaceId: number },
  ): Promise<QuerySource[]> {
    const rows = await sql<SourceRow>`
      select ${sql.raw(SOURCE_COLUMNS)} from query_sources
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and status <> 'archived'
      order by id asc
    `.execute(executor);
    return rows.rows.map(sourceOf);
  }
}
