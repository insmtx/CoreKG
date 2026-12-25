import { rest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { UnsupportedCommandError } from '../legacy'

interface SourceDto {
  id: string
  namespace_id?: string
  source_type: string
  name: string
  config: unknown
  status: string
}

interface DbTableDto {
  name: string
  primary_key?: string
  key_columns?: string[]
  columns: string[]
}

interface SheetDto {
  id: string
  name: string
}

function idOf(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function paginate<T>(items: T[], data: any): T[] {
  const offset = Math.max(idOf(data?.offset), 0)
  const limit = idOf(data?.limit) || 100
  return items.slice(offset, offset + limit)
}

function keywordOf(data: any, field: string): string {
  const filter = (data?.filters ?? []).find((item: any) => item.field === field)
  return String(filter?.value?.[0] ?? '')
    .trim()
    .toLowerCase()
}

async function sourcesOf(namespacePublicId: string): Promise<SourceDto[]> {
  const body = await rest<{ items: SourceDto[] }>(
    'GET',
    `/v3/sources?namespace_id=${encodeURIComponent(namespacePublicId)}`,
  )
  return body.items.filter((source) => source.source_type === 'database')
}

async function tablesOf(sourcePublicId: string): Promise<DbTableDto[]> {
  const body = await rest<{ items: DbTableDto[] }>(
    'GET',
    `/v3/sources/${encodeURIComponent(sourcePublicId)}/db/tables`,
  )
  return body.items
}

async function sourceNamed(
  namespacePublicId: string,
  name: string,
): Promise<SourceDto | undefined> {
  return (await sourcesOf(namespacePublicId)).find((source) => source.name === name)
}

const getNameByModuleIDs = async (data: any) => {
  const first = data?.module_id_list?.[0]
  const ids: unknown[] = Array.isArray(first?.ids) ? first.ids : []
  const nameList: Array<{ id: number; name: string }> = []
  for (const id of ids) {
    const space = await rest<{ name: string }>(
      'GET',
      `/v3/namespaces/${encodeURIComponent(publicIdOf(idOf(id)))}`,
    )
    nameList.push({ id: idOf(id), name: space.name })
  }
  return { name_list: nameList }
}

const listForestDB = async (data: any) => {
  const namespacePublicId = publicIdOf(idOf(data?.forest_id))
  const keyword = keywordOf(data, 'db_name')
  const items = (await sourcesOf(namespacePublicId))
    .filter((source) => !keyword || source.name.toLowerCase().includes(keyword))
    .map((source) => ({
      forest_db_id: numericId(source.id),
      forest_id: numericId(namespacePublicId),
      db_name: source.name,
      database: source.name,
      host: '',
      port: 0,
      username: '',
      password: '',
      data_rows: 0,
      data_size: 0,
      enable: source.status === 'active',
    }))
  return { db_list: paginate(items, data), total: items.length }
}

const listForestTable = async (data: any) => {
  const namespacePublicId = publicIdOf(idOf(data?.forest_id))
  const source = await sourceNamed(namespacePublicId, String(data?.forest_db_name ?? ''))
  if (source === undefined) {
    return { table_list: [], total: 0 }
  }
  const keyword = keywordOf(data, 'forest_table_name')
  const items = (await tablesOf(source.id))
    .filter((table) => !keyword || table.name.toLowerCase().includes(keyword))
    .map((table) => ({
      forest_table_name: table.name,
      primary_key: table.primary_key ?? '',
      key_columns: table.key_columns ?? [],
      columns: table.columns,
      data_rows: 0,
      data_size: 0,
    }))
  return { table_list: paginate(items, data), total: items.length }
}

const getTableMetadata = async (data: any) => {
  if (data?.forest_db_name !== undefined) {
    const namespacePublicId = publicIdOf(idOf(data?.forest_id))
    const source = await sourceNamed(namespacePublicId, String(data.forest_db_name))
    const table =
      source === undefined
        ? undefined
        : (await tablesOf(source.id)).find(
            (item) => item.name === String(data?.forest_table_name ?? ''),
          )
    if (table === undefined) {
      return { column_list: [] }
    }
    return {
      column_list: table.columns.map((column) => ({
        column_name: column,
        column_type: '',
        column_comment: '',
      })),
    }
  }
  const fileId = idOf(data?.forest_file_id ?? data?.file_id)
  if (fileId <= 0) {
    throw new UnsupportedCommandError('forest.GetForestTableMetadata')
  }
  // Excel rows: the legacy table metadata call is also used for sheet pages.
  const sheets = await rest<{ items: SheetDto[] }>(
    'GET',
    `/v3/excel/sheets?document_id=${encodeURIComponent(publicIdOf(fileId))}`,
  )
  const sheet = sheets.items[0]
  if (sheet === undefined) {
    return { columns: [], rows: [], total: 0 }
  }
  return rest(
    'GET',
    `/v3/excel/sheets/${encodeURIComponent(sheet.id)}/rows?offset=${idOf(
      data?.offset,
    )}&limit=${idOf(data?.limit) || 100}`,
  )
}

const getForestDBInstance = async (data: any) => {
  const sources = await sourcesOf(publicIdOf(idOf(data?.forest_id)))
  const source = sources[0]
  if (source === undefined) {
    return {}
  }
  const config = (
    typeof source.config === 'object' && source.config !== null ? source.config : {}
  ) as Record<string, unknown>
  return {
    forest_db_instance_id: numericId(source.id),
    name: source.name,
    dsnRef: typeof config.dsn_ref === 'string' ? config.dsn_ref : '',
    schema: typeof config.schema === 'string' ? config.schema : 'public',
    tables: JSON.stringify(config.tables ?? [], null, 2),
    ...(typeof config.batch_size === 'number' ? { batchSize: config.batch_size } : {}),
  }
}

const deleteForestDB = async (data: any) => {
  const id = idOf(data?.forest_db_id ?? data?.id)
  await rest('DELETE', `/v3/sources/${encodeURIComponent(publicIdOf(id))}`)
  return {}
}

/** V3 stores only the DSN env-var name; the password never leaves the server. */
function databaseConfigOf(data: any): Record<string, unknown> {
  const raw = data?.tables
  let tables: unknown
  if (Array.isArray(raw)) {
    tables = raw
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    tables = JSON.parse(raw)
  } else {
    tables = []
  }
  const batchSize = data?.batchSize ?? data?.batch_size
  return {
    dsn_ref: String(data?.dsnRef ?? data?.dsn_ref ?? ''),
    schema: String(data?.schema ?? ''),
    tables,
    ...(batchSize === undefined ? {} : { batch_size: Number(batchSize) }),
  }
}

const createForestDBInstance = async (data: any) => {
  const source = await rest<SourceDto>('POST', '/v3/sources', {
    namespace_id: publicIdOf(idOf(data?.forest_id)),
    source_type: 'database',
    name: String(data?.name ?? ''),
    config: databaseConfigOf(data),
  })
  return { forest_db_instance_id: numericId(source.id) }
}

const modifyForestDBInstance = async (data: any) => {
  const source = (await sourcesOf(publicIdOf(idOf(data?.forest_id))))[0]
  if (source === undefined) {
    throw new UnsupportedCommandError('forest.ModifyForestDBInstance: no source')
  }
  await rest('PATCH', `/v3/sources/${encodeURIComponent(source.id)}`, {
    name: String(data?.name ?? source.name),
    config: databaseConfigOf(data),
  })
  return {}
}

const testForestDBInstanceConnection = async (data: any) =>
  rest('POST', '/v3/sources/db/test', {
    namespace_id: publicIdOf(idOf(data?.forest_id)),
    config: databaseConfigOf(data),
  })

export const dbCommands = {
  'forest.GetNameByModuleIDs': getNameByModuleIDs,
  'forest.ListForestDB': listForestDB,
  'forest.ListForestTable': listForestTable,
  'forest.GetForestTableMetadata': getTableMetadata,
  'forest.GetForestDBInstance': getForestDBInstance,
  'forest.DeleteForestDB': deleteForestDB,
  'forest.CreateForestDBInstance': createForestDBInstance,
  'forest.ModifyForestDBInstance': modifyForestDBInstance,
  'forest.TestForestDBInstanceConnection': testForestDBInstanceConnection,
}
