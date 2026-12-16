import type { DatabaseConnectionResponse } from '@corekg/contracts'
import { rest } from '../client'

export type { DatabaseConnectionResponse }

/** 对应 contracts 的 databaseTableSchema（snake_case API DTO）。 */
export interface DatabaseTableRequest {
  name: string
  primary_key: string
  columns: string[]
  where?: string
}

export interface CreateDatabaseConnectionRequest {
  name: string
  driver: 'postgres' | 'mysql'
  dsn_ref: string
  schema_name: string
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
}

export interface DatabaseQueryResponse {
  columns: string[]
  rows: string[][]
  truncated: boolean
  row_count: number
  elapsed_ms: number
}

export interface DatabaseTableSummary {
  name: string
  primary_key: string
  columns: string[]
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

export function listDatabaseTables(
  nsId: string,
  id: string,
): Promise<{ items: DatabaseTableSummary[] }> {
  return rest('GET', connectionPath(nsId, id, 'tables'))
}

export function listDatabaseRows(
  nsId: string,
  id: string,
  table: string,
  offset: number,
  limit: number,
): Promise<{ columns: string[]; rows: string[][]; offset: number; limit: number }> {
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
