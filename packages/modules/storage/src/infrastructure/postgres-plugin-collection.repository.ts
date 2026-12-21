import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { PluginCollection, PluginRecord, PluginStorageStatus } from "../domain/plugin-storage.js";
import type {
  Executor,
  NewPluginCollection,
  NewPluginRecord,
  PluginCollectionRepository,
  QueryRecordsInput,
  Trx,
} from "../application/ports.js";

interface CollectionRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  plugin_key: string;
  name: string;
  indexed_fields: unknown;
  quota_records: number | null;
  quota_bytes: string | null;
  status: PluginStorageStatus;
  created_at: Date;
  updated_at: Date;
}

const COLLECTION_COLUMNS = `
  id, public_id, org_id, namespace_id, plugin_key, name, indexed_fields,
  quota_records, quota_bytes, status, created_at, updated_at`;

const collectionOf = (row: CollectionRow): PluginCollection => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  pluginKey: row.plugin_key,
  name: row.name,
  indexedFields: Array.isArray(row.indexed_fields) ? (row.indexed_fields as string[]) : [],
  quotaRecords: row.quota_records,
  quotaBytes: row.quota_bytes === null ? null : Number(row.quota_bytes),
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

interface RecordRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  collection_id: string;
  data: unknown;
  status: PluginStorageStatus;
  created_at: Date;
  updated_at: Date;
}

const RECORD_COLUMNS = `
  id, public_id, org_id, namespace_id, collection_id, data, status, created_at, updated_at`;

const recordOf = (row: RecordRow): PluginRecord => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  collectionId: Number(row.collection_id),
  data: (row.data ?? {}) as Record<string, unknown>,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class PostgresPluginCollectionRepository implements PluginCollectionRepository {
  constructor(readonly db: Db) {}

  async insertCollection(trx: Trx, input: NewPluginCollection): Promise<PluginCollection> {
    const rows = await sql<CollectionRow>`
      insert into plugin_collections (
        public_id, org_id, namespace_id, plugin_key, name, indexed_fields,
        quota_records, quota_bytes, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.pluginKey}, ${input.name},
        ${JSON.stringify(input.indexedFields)}::jsonb, ${input.quotaRecords}, ${input.quotaBytes},
        ${input.createdBy}
      )
      returning ${sql.raw(COLLECTION_COLUMNS)}
    `.execute(trx);
    return collectionOf(rows.rows[0]!);
  }

  async findActiveCollection(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    pluginKey: string,
    publicId: string,
  ): Promise<PluginCollection | null> {
    const rows = await sql<CollectionRow>`
      select ${sql.raw(COLLECTION_COLUMNS)} from plugin_collections
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and plugin_key = ${pluginKey} and public_id = ${publicId} and status = 'active'
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : collectionOf(rows.rows[0]);
  }

  async listActiveCollections(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    pluginKey: string,
  ): Promise<PluginCollection[]> {
    const rows = await sql<CollectionRow>`
      select ${sql.raw(COLLECTION_COLUMNS)} from plugin_collections
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and plugin_key = ${pluginKey} and status = 'active'
      order by id asc
    `.execute(executor);
    return rows.rows.map(collectionOf);
  }

  async markCollectionDeleted(trx: Trx, collectionId: number): Promise<void> {
    await sql`
      update plugin_collections set status = 'deleted', updated_at = now()
      where id = ${collectionId} and status = 'active'
    `.execute(trx);
  }

  async deleteCollectionRecords(trx: Trx, collectionId: number): Promise<void> {
    await sql`
      update plugin_records set status = 'deleted', updated_at = now()
      where collection_id = ${collectionId} and status = 'active'
    `.execute(trx);
  }

  async findActiveRecord(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    collectionId: number,
    publicId: string,
  ): Promise<PluginRecord | null> {
    const rows = await sql<RecordRow>`
      select ${sql.raw(RECORD_COLUMNS)} from plugin_records
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and collection_id = ${collectionId} and public_id = ${publicId} and status = 'active'
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : recordOf(rows.rows[0]);
  }

  async insertRecord(trx: Trx, input: NewPluginRecord): Promise<PluginRecord> {
    const rows = await sql<RecordRow>`
      insert into plugin_records (public_id, org_id, namespace_id, collection_id, data, created_by)
      values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.collectionId},
        ${JSON.stringify(input.data)}::jsonb, ${input.createdBy}
      )
      returning ${sql.raw(RECORD_COLUMNS)}
    `.execute(trx);
    return recordOf(rows.rows[0]!);
  }

  async updateRecord(
    trx: Trx,
    recordId: number,
    data: Record<string, unknown>,
    now: Date,
  ): Promise<PluginRecord> {
    const rows = await sql<RecordRow>`
      update plugin_records set data = ${JSON.stringify(data)}::jsonb, updated_at = ${now}
      where id = ${recordId} and status = 'active'
      returning ${sql.raw(RECORD_COLUMNS)}
    `.execute(trx);
    return recordOf(rows.rows[0]!);
  }

  async markRecordDeleted(trx: Trx, recordId: number): Promise<void> {
    await sql`
      update plugin_records set status = 'deleted', updated_at = now()
      where id = ${recordId} and status = 'active'
    `.execute(trx);
  }

  async queryRecords(executor: Executor, input: QueryRecordsInput): Promise<PluginRecord[]> {
    let where = sql`org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
      and collection_id = ${input.collectionId} and status = 'active'`;
    for (const condition of input.conditions) {
      if (condition.op === "eq") {
        where = sql`${where} and data @> ${JSON.stringify({ [condition.field]: condition.value })}::jsonb`;
      } else {
        const op = condition.op === "gte" ? ">=" : "<=";
        if (condition.numeric) {
          where = sql`${where} and jsonb_typeof(data->${condition.field}) = 'number'
            and (data->>${condition.field})::numeric ${sql.raw(op)} ${condition.value}`;
        } else {
          where = sql`${where} and (data->>${condition.field}) ${sql.raw(op)} ${condition.value}`;
        }
      }
    }
    const rows = await sql<RecordRow>`
      select ${sql.raw(RECORD_COLUMNS)} from plugin_records
      where ${where}
      order by id asc
      limit ${input.limit} offset ${input.offset}
    `.execute(executor);
    return rows.rows.map(recordOf);
  }
}
