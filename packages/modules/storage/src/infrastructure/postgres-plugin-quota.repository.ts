import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { PluginQuota } from "../domain/plugin-storage.js";
import type { Executor, PluginQuotaRepository, Trx } from "../application/ports.js";

interface QuotaRow {
  id: string;
  org_id: string;
  namespace_id: string;
  plugin_key: string;
  max_bytes: string;
  max_records: number;
  status: "active";
  created_at: Date;
  updated_at: Date;
}

const quotaOf = (row: QuotaRow): PluginQuota => ({
  id: Number(row.id),
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  pluginKey: row.plugin_key,
  maxBytes: Number(row.max_bytes),
  maxRecords: row.max_records,
  status: "active",
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const QUOTA_COLUMNS = `
  id, org_id, namespace_id, plugin_key, max_bytes, max_records, status, created_at, updated_at`;

export class PostgresPluginQuotaRepository implements PluginQuotaRepository {
  constructor(readonly db: Db) {}

  async find(executor: Executor, orgId: number, namespaceId: number, pluginKey: string): Promise<PluginQuota | null> {
    const rows = await sql<QuotaRow>`
      select ${sql.raw(QUOTA_COLUMNS)} from plugin_storage_quotas
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and plugin_key = ${pluginKey} and status = 'active'
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : quotaOf(rows.rows[0]);
  }

  async upsert(
    trx: Trx,
    input: { orgId: number; namespaceId: number; pluginKey: string; maxBytes: number; maxRecords: number; actorId: number },
  ): Promise<PluginQuota> {
    const rows = await sql<QuotaRow>`
      insert into plugin_storage_quotas (org_id, namespace_id, plugin_key, max_bytes, max_records, created_by)
      values (${input.orgId}, ${input.namespaceId}, ${input.pluginKey}, ${input.maxBytes}, ${input.maxRecords}, ${input.actorId})
      on conflict (namespace_id, plugin_key) do update
        set max_bytes = excluded.max_bytes, max_records = excluded.max_records, updated_at = now()
      returning ${sql.raw(QUOTA_COLUMNS)}
    `.execute(trx);
    return quotaOf(rows.rows[0]!);
  }

  async sumActiveFileBytes(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    pluginKey: string,
  ): Promise<number> {
    const rows = await sql<{ total: string }>`
      select coalesce(sum(size_bytes), 0)::text as total from storage_files
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and owner_kind = 'plugin' and owner_key = ${pluginKey} and status = 'active'
    `.execute(executor);
    return Number(rows.rows[0]?.total ?? "0");
  }

  async findCollectionQuota(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    pluginKey: string,
    collectionId: number,
  ): Promise<{ quotaRecords: number | null; quotaBytes: number | null } | null> {
    const rows = await sql<{ quota_records: number | null; quota_bytes: string | null }>`
      select quota_records, quota_bytes::text from plugin_collections
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and plugin_key = ${pluginKey} and id = ${collectionId} and status = 'active'
      limit 1
    `.execute(executor);
    const row = rows.rows[0];
    if (row === undefined) return null;
    return {
      quotaRecords: row.quota_records,
      quotaBytes: row.quota_bytes === null ? null : Number(row.quota_bytes),
    };
  }

  async recordStats(
    executor: Executor,
    collectionId: number,
    excludeRecordId: number | null,
  ): Promise<{ count: number; bytes: number }> {
    const rows = await sql<{ count: string; bytes: string }>`
      select count(*)::text as count, coalesce(sum(octet_length(data::text)), 0)::text as bytes
      from plugin_records
      where collection_id = ${collectionId} and status = 'active'
        and (${excludeRecordId}::bigint is null or id <> ${excludeRecordId}::bigint)
    `.execute(executor);
    return { count: Number(rows.rows[0]?.count ?? "0"), bytes: Number(rows.rows[0]?.bytes ?? "0") };
  }

  async lockQuota(trx: Trx, orgId: number, namespaceId: number, pluginKey: string): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtext(${`plugin_quota:${orgId}:${namespaceId}:${pluginKey}`}))`.execute(trx);
  }

  async lockCollection(trx: Trx, collectionId: number): Promise<void> {
    await sql`select pg_advisory_xact_lock(${collectionId}::bigint)`.execute(trx);
  }
}
