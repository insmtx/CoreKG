import type { DatabaseConnectionResponse, DatabaseDriver } from '@corekg/contracts'
import { queryOf, rest } from '../client'

export type { DatabaseConnectionResponse, DatabaseDriver }

/** 对应 contracts 的 databaseTableSchema（snake_case API DTO）。 */
export interface DatabaseTableRequest {
  name: string
  primary_key?: string
  key_columns?: string[]
  columns: string[]
  where?: string
}

export interface CreateDatabaseConnectionRequest {
  name?: string
  driver: DatabaseDriver
  dsn_ref: string
  schema_name?: string
  allowed_tables: DatabaseTableRequest[]
}

/** driver 创建后不可变，更新请求没有 driver 字段。 */
export interface UpdateDatabaseConnectionRequest {
  name?: string
  dsn_ref?: string
  schema_name?: string
  allowed_tables?: DatabaseTableRequest[]
}

export interface DatabaseConnectionTestResponse {
  connection_status: 'valid' | 'invalid'
  failure_reason: string
  version?: string
  table_count?: number
  tables_truncated?: boolean
  elapsed_ms?: number
}

export interface DatabaseQueryResponse {
  columns: string[]
  rows: (string | null)[][]
  truncated: boolean
  row_count: number
  elapsed_ms: number
}

export interface DatabaseSchemaPage {
  items: Array<{ name: string }>
  truncated: boolean
  offset: number
}

export interface DatabaseColumnInfo {
  name: string
  data_type: string
  nullable: boolean
  primary_key: boolean
}

export interface DatabaseRowPage {
  columns: string[]
  rows: (string | null)[][]
  offset: number
  limit: number
}

export interface DatabaseHistoryRecord {
  id: string
  connection_id: string
  principal_kind: 'user' | 'api_key'
  principal_id: string
  action: 'schema' | 'query'
  sql: string
  sql_complete: boolean
  parameterized: boolean
  sql_sha256: string
  success: boolean
  error_code: string | null
  row_count: number
  affected_rows: number | null
  elapsed_ms: number
  truncated: boolean
  has_result: boolean
  created_at: string
}

export interface DatabaseRecordResult {
  record_id: string
  columns: string[]
  rows: (string | null)[][]
  truncated: boolean
  row_count: number
  elapsed_ms: number
}

export interface DatabaseSavedQuery {
  id: string
  connection_id: string
  sql: string
  sql_sha256: string
  created_at: string
  updated_at: string
}

function connectionPath(nsId: string, id?: string, ...parts: string[]): string {
  let path = `/v3/namespaces/${encodeURIComponent(nsId)}/database/connections`
  if (id !== undefined) {
    path += `/${encodeURIComponent(id)}`
  }
  for (const part of parts) {
    path += `/${part}`
  }
  return path
}

export function listDatabaseConnections(
  nsId: string,
): Promise<{ items: DatabaseConnectionResponse[] }> {
  return rest('GET', connectionPath(nsId))
}

export function createDatabaseConnection(
  nsId: string,
  input: CreateDatabaseConnectionRequest,
): Promise<DatabaseConnectionResponse> {
  return rest('POST', connectionPath(nsId), input)
}

export function updateDatabaseConnection(
  nsId: string,
  id: string,
  input: UpdateDatabaseConnectionRequest,
): Promise<DatabaseConnectionResponse> {
  return rest('PATCH', connectionPath(nsId, id), input)
}

export function deleteDatabaseConnection(nsId: string, id: string): Promise<void> {
  return rest('DELETE', connectionPath(nsId, id))
}

export function testDatabaseConnection(
  nsId: string,
  id: string,
): Promise<DatabaseConnectionTestResponse> {
  return rest('POST', connectionPath(nsId, id, 'test'))
}

export function testDatabaseDraft(
  nsId: string,
  input: CreateDatabaseConnectionRequest,
): Promise<DatabaseConnectionTestResponse> {
  return rest('POST', connectionPath(nsId, undefined, 'test'), input)
}

export function listDatabaseSchemaTables(
  nsId: string,
  connectionId: string,
  opts: { search?: string; offset?: number } = {},
): Promise<DatabaseSchemaPage> {
  return rest(
    'GET',
    `${connectionPath(nsId, connectionId, 'tables')}${queryOf({
      search: opts.search,
      offset: opts.offset,
    })}`,
  )
}

export function describeDatabaseTable(
  nsId: string,
  connectionId: string,
  table: string,
): Promise<{ items: DatabaseColumnInfo[] }> {
  return rest(
    'GET',
    connectionPath(nsId, connectionId, 'tables', encodeURIComponent(table), 'columns'),
  )
}

export function listDatabaseRows(
  nsId: string,
  id: string,
  table: string,
  offset: number,
  limit: number,
): Promise<DatabaseRowPage> {
  return rest(
    'GET',
    `${connectionPath(nsId, id, 'tables', encodeURIComponent(table), 'rows')}?offset=${offset}&limit=${limit}`,
  )
}

export function queryDatabase(
  nsId: string,
  id: string,
  input: { sql: string; params?: unknown[] },
): Promise<DatabaseQueryResponse> {
  return rest('POST', connectionPath(nsId, id, 'query'), input)
}

export function listDatabaseHistory(
  nsId: string,
  connectionId: string,
  limit = 100,
): Promise<{ items: DatabaseHistoryRecord[] }> {
  return rest(
    'GET',
    `${connectionPath(nsId, connectionId, 'history')}${queryOf({ limit })}`,
  )
}

export function getDatabaseRecordResult(
  nsId: string,
  recordId: string,
): Promise<DatabaseRecordResult> {
  return rest(
    'GET',
    `/v3/namespaces/${encodeURIComponent(nsId)}/database/records/${encodeURIComponent(recordId)}/result`,
  )
}

export function listDatabaseSavedQueries(
  nsId: string,
  connectionId: string,
): Promise<{ items: DatabaseSavedQuery[] }> {
  return rest('GET', connectionPath(nsId, connectionId, 'saved-queries'))
}

export function saveDatabaseQuery(
  nsId: string,
  connectionId: string,
  sql: string,
): Promise<DatabaseSavedQuery> {
  return rest('POST', connectionPath(nsId, connectionId, 'saved-queries'), { sql })
}

export function removeDatabaseSavedQuery(
  nsId: string,
  connectionId: string,
  savedId: string,
): Promise<void> {
  return rest(
    'DELETE',
    connectionPath(nsId, connectionId, 'saved-queries', encodeURIComponent(savedId)),
  )
}

export const listDatabaseSavedQuery = listDatabaseSavedQueries
export const saveDatabaseSavedQuery = saveDatabaseQuery
