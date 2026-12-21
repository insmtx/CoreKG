import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  DatabaseHistoryRepository,
  DatabaseRecordInput,
  DatabaseRecordRow,
  DatabaseRecordSummary,
  DatabaseResultSnapshot,
  DatabaseSavedQuery,
  DatabasePrincipalKind,
  DatabaseRecordAction,
} from "../application/database-history-ports.js";
import type { Trx } from "../application/ports.js";

interface RecordSummaryRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  connection_id: string;
  principal_kind: DatabasePrincipalKind;
  principal_id: string;
  action: DatabaseRecordAction;
  sql: string;
  sql_complete: boolean;
  parameterized: boolean;
  sql_sha256: string;
  success: boolean;
  error_code: string | null;
  row_count: number;
  affected_rows: string | null;
  elapsed_ms: number;
  truncated: boolean;
  target_hash: string;
  has_result: boolean;
  created_at: Date;
}

interface RecordRow extends Omit<RecordSummaryRow, "has_result"> {
  result: unknown;
  request_public_id: string | null;
  status: "active" | "archived";
}

interface SavedQueryRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  connection_id: string;
  created_by: string;
  sql: string;
  sql_sha256: string;
  status: "active" | "archived";
  created_at: Date;
  updated_at: Date;
}

const summaryOf = (row: RecordSummaryRow): DatabaseRecordSummary => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  connectionId: Number(row.connection_id),
  principalKind: row.principal_kind,
  principalId: Number(row.principal_id),
  action: row.action,
  sql: row.sql,
  sqlComplete: row.sql_complete,
  parameterized: row.parameterized,
  sqlSha256: row.sql_sha256,
  success: row.success,
  errorCode: row.error_code,
  rowCount: row.row_count,
  affectedRows: row.affected_rows === null ? null : Number(row.affected_rows),
  elapsedMs: row.elapsed_ms,
  truncated: row.truncated,
  targetHash: row.target_hash,
  hasResult: row.has_result,
  createdAt: row.created_at,
});

const recordOf = (row: RecordRow): DatabaseRecordRow => ({
  ...summaryOf({
    ...row,
    has_result: row.result !== null,
  }),
  result: (row.result ?? null) as DatabaseResultSnapshot | null,
  requestPublicId: row.request_public_id,
  status: row.status,
});

const savedQueryOf = (row: SavedQueryRow): DatabaseSavedQuery => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  connectionId: Number(row.connection_id),
  createdBy: Number(row.created_by),
  sql: row.sql,
  sqlSha256: row.sql_sha256,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class PostgresDatabaseHistoryRepository implements DatabaseHistoryRepository {
  constructor(private readonly db: Db) {}

  async insertRecord(
    trx: Trx,
    input: DatabaseRecordInput & {
      publicId: string;
      sql: string;
      sqlComplete: boolean;
      sqlSha256: string;
    },
  ): Promise<DatabaseRecordSummary> {
    const result = await sql<RecordSummaryRow>`
      insert into database_query_records (
        public_id, org_id, namespace_id, connection_id, principal_kind,
        principal_id, action, sql, sql_complete, parameterized, sql_sha256,
        success, error_code, row_count, affected_rows, elapsed_ms, truncated,
        target_hash, result, request_public_id
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.connectionId},
        ${input.principalKind}, ${input.principalId}, ${input.action}, ${input.sql},
        ${input.sqlComplete}, ${input.parameterized}, ${input.sqlSha256},
        ${input.success}, ${input.errorCode ?? null}, ${input.rowCount},
        ${input.affectedRows ?? null}, ${input.elapsedMs}, ${input.truncated},
        ${input.targetHash},
        ${input.result === undefined || input.result === null ? null : JSON.stringify(input.result)}::jsonb,
        ${input.requestPublicId ?? null}
      )
      returning
        id, public_id, org_id, namespace_id, connection_id, principal_kind,
        principal_id, action, sql, sql_complete, parameterized, sql_sha256,
        success, error_code, row_count, affected_rows, elapsed_ms, truncated,
        target_hash, (result is not null) as has_result, created_at
    `.execute(trx);
    return summaryOf(result.rows[0]!);
  }

  async trimRecords(trx: Trx, connectionId: number, keep: number): Promise<void> {
    await sql`
      update database_query_records
      set status = 'archived', result = null
      where id in (
        select id from database_query_records
        where connection_id = ${connectionId} and status = 'active'
        order by created_at desc, id desc
        offset ${keep}
      )
    `.execute(trx);
  }

  async trimSnapshots(trx: Trx, connectionId: number, keep: number): Promise<void> {
    await sql`
      update database_query_records
      set result = null
      where id in (
        select id from database_query_records
        where connection_id = ${connectionId}
          and status = 'active'
          and result is not null
        order by created_at desc, id desc
        offset ${keep}
      )
    `.execute(trx);
  }

  async listRecords(
    orgId: number,
    namespaceId: number,
    connectionId: number,
    targetHash: string,
    limit: number,
  ): Promise<DatabaseRecordSummary[]> {
    const result = await sql<RecordSummaryRow>`
      select
        id, public_id, org_id, namespace_id, connection_id, principal_kind,
        principal_id, action, sql, sql_complete, parameterized, sql_sha256,
        success, error_code, row_count, affected_rows, elapsed_ms, truncated,
        target_hash, (result is not null) as has_result, created_at
      from database_query_records
      where org_id = ${orgId}
        and namespace_id = ${namespaceId}
        and connection_id = ${connectionId}
        and status = 'active'
        and target_hash = ${targetHash}
      order by created_at desc, id desc
      limit ${limit}
    `.execute(this.db);
    return result.rows.map(summaryOf);
  }

  async findRecordByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseRecordRow | undefined> {
    const result = await sql<RecordRow>`
      select * from database_query_records
      where org_id = ${orgId}
        and namespace_id = ${namespaceId}
        and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : recordOf(result.rows[0]);
  }

  async insertSavedQuery(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      connectionId: number;
      actorId: number;
      sql: string;
      sqlSha256: string;
    },
  ): Promise<DatabaseSavedQuery> {
    const result = await sql<SavedQueryRow>`
      insert into database_saved_queries (
        public_id, org_id, namespace_id, connection_id, created_by, sql, sql_sha256
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.connectionId},
        ${input.actorId}, ${input.sql}, ${input.sqlSha256}
      )
      on conflict (connection_id, sql_sha256) where status = 'active'
      do update set updated_at = now()
      returning *
    `.execute(trx);
    return savedQueryOf(result.rows[0]!);
  }

  async listSavedQueries(
    orgId: number,
    namespaceId: number,
    connectionId: number,
  ): Promise<DatabaseSavedQuery[]> {
    const result = await sql<SavedQueryRow>`
      select * from database_saved_queries
      where org_id = ${orgId}
        and namespace_id = ${namespaceId}
        and connection_id = ${connectionId}
        and status = 'active'
      order by updated_at desc, id desc
    `.execute(this.db);
    return result.rows.map(savedQueryOf);
  }

  async archiveSavedQuery(
    orgId: number,
    namespaceId: number,
    connectionId: number,
    publicId: string,
  ): Promise<void> {
    await sql`
      update database_saved_queries
      set status = 'archived', updated_at = now()
      where org_id = ${orgId}
        and namespace_id = ${namespaceId}
        and connection_id = ${connectionId}
        and public_id = ${publicId}
        and status = 'active'
    `.execute(this.db);
  }
}
