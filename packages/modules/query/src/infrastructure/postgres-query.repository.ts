import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  Executor,
  NewQueryRun,
  NewQuerySavedResult,
  NewQuerySource,
  QueryPrincipalKind,
  QueryRepository,
  QueryRun,
  QueryRunKind,
  QueryRunStatus,
  QuerySavedResult,
  QuerySavedResultStatus,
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

interface RunRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  principal_kind: string;
  principal_id: string;
  agent_id: string | null;
  run_kind: string;
  // pg parses int8[] as string[] (bigint would lose precision as numbers).
  source_ids: string[] | null;
  request_summary: string;
  request_sha256: string;
  status: string;
  row_count: number;
  bytes_returned: number;
  elapsed_ms: number;
  truncated: boolean;
  error_code: string | null;
  created_at: Date;
}

export const runOf = (row: RunRow): QueryRun => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  principalKind: row.principal_kind as QueryPrincipalKind,
  principalId: Number(row.principal_id),
  agentId: row.agent_id === null ? null : Number(row.agent_id),
  runKind: row.run_kind as QueryRunKind,
  sourceIds: (row.source_ids ?? []).map(Number),
  requestSummary: row.request_summary,
  requestSha256: row.request_sha256,
  status: row.status as QueryRunStatus,
  rowCount: row.row_count,
  bytesReturned: row.bytes_returned,
  elapsedMs: row.elapsed_ms,
  truncated: row.truncated,
  errorCode: row.error_code,
  createdAt: row.created_at,
});

const RUN_COLUMNS = `
  id, public_id, org_id, namespace_id, principal_kind, principal_id, agent_id,
  run_kind, source_ids, request_summary, request_sha256, status, row_count,
  bytes_returned, elapsed_ms, truncated, error_code, created_at`;

interface SavedRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  run_id: string;
  file_id: string;
  title: string;
  schema: unknown;
  row_count: number;
  status: string;
  created_by: string;
  created_at: Date;
}

export const savedOf = (row: SavedRow): QuerySavedResult => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  runId: Number(row.run_id),
  fileId: Number(row.file_id),
  title: row.title,
  schema: (row.schema ?? { columns: [] }) as { columns: string[] },
  rowCount: row.row_count,
  status: row.status as QuerySavedResultStatus,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
});

const SAVED_COLUMNS = `
  id, public_id, org_id, namespace_id, run_id, file_id, title, "schema",
  row_count, status, created_by, created_at`;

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

  async insertRun(trx: Trx, input: NewQueryRun): Promise<QueryRun> {
    const rows = await sql<RunRow>`
      insert into query_runs (
        public_id, org_id, namespace_id, principal_kind, principal_id, agent_id,
        run_kind, source_ids, request_summary, request_sha256, status,
        row_count, bytes_returned, elapsed_ms, truncated, error_code
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.principalKind},
        ${input.principalId}, ${input.agentId}, ${input.runKind},
        ${input.sourceIds}::bigint[], ${input.requestSummary}, ${input.requestSha256},
        ${input.status}, ${input.rowCount}, ${input.bytesReturned}, ${input.elapsedMs},
        ${input.truncated}, ${input.errorCode}
      )
      returning ${sql.raw(RUN_COLUMNS)}
    `.execute(trx);
    return runOf(rows.rows[0]!);
  }

  async findRunByPublicId(
    executor: Executor,
    input: { orgId: number; namespaceId: number; publicId: string },
  ): Promise<QueryRun | null> {
    const rows = await sql<RunRow>`
      select ${sql.raw(RUN_COLUMNS)} from query_runs
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and public_id = ${input.publicId}
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : runOf(rows.rows[0]);
  }

  async listRuns(
    executor: Executor,
    input: { orgId: number; namespaceId: number; limit: number; offset: number },
  ): Promise<QueryRun[]> {
    const rows = await sql<RunRow>`
      select ${sql.raw(RUN_COLUMNS)} from query_runs
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
      order by created_at desc, id desc
      limit ${input.limit} offset ${input.offset}
    `.execute(executor);
    return rows.rows.map(runOf);
  }

  async findSourcesByIds(
    executor: Executor,
    input: { orgId: number; namespaceId: number; ids: number[] },
  ): Promise<QuerySource[]> {
    if (input.ids.length === 0) return [];
    const rows = await sql<SourceRow>`
      select ${sql.raw(SOURCE_COLUMNS)} from query_sources
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and id = any(${input.ids}::bigint[])
      order by id asc
    `.execute(executor);
    return rows.rows.map(sourceOf);
  }

  async insertSavedResult(trx: Trx, input: NewQuerySavedResult): Promise<QuerySavedResult> {
    const rows = await sql<SavedRow>`
      insert into query_saved_results (
        public_id, org_id, namespace_id, run_id, file_id, title, "schema",
        row_count, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.runId},
        ${input.fileId}, ${input.title}, ${JSON.stringify(input.schema)}::jsonb,
        ${input.rowCount}, ${input.createdBy}
      )
      returning ${sql.raw(SAVED_COLUMNS)}
    `.execute(trx);
    return savedOf(rows.rows[0]!);
  }

  async deleteSavedResult(trx: Trx, id: number): Promise<void> {
    await sql`delete from query_saved_results where id = ${id}`.execute(trx);
  }
}
