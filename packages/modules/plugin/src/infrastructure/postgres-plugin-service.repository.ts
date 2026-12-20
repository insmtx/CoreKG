import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { PluginServiceRecord, PluginServiceStatus } from "../domain/plugin-service.js";
import type {
  PluginServiceRepository,
  Trx,
  UpsertPluginServiceInput,
} from "../application/ports.js";

interface ServiceRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  plugin_key: string;
  plugin_version: string;
  endpoint: string;
  capabilities: Record<string, unknown>;
  status: PluginServiceStatus;
  created_at: Date;
  updated_at: Date;
}

const recordOf = (row: ServiceRow): PluginServiceRecord => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  pluginKey: row.plugin_key,
  pluginVersion: row.plugin_version,
  endpoint: row.endpoint,
  capabilities: row.capabilities ?? {},
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// Reads push down org_id + namespace_id; no fetch-then-filter.
const SELECT_COLUMNS = sql`
  id, public_id, org_id, namespace_id, plugin_key, plugin_version,
  endpoint, capabilities, status, created_at, updated_at
`;

export class PostgresPluginServiceRepository implements PluginServiceRepository {
  constructor(private readonly db: Db) {}

  async list(input: { orgId: number; namespaceId: number }): Promise<PluginServiceRecord[]> {
    const rows = await sql<ServiceRow>`
      select ${SELECT_COLUMNS} from plugin_services
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
      order by plugin_key
    `.execute(this.db);
    return rows.rows.map(recordOf);
  }

  async findActive(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<PluginServiceRecord | undefined> {
    const rows = await sql<ServiceRow>`
      select ${SELECT_COLUMNS} from plugin_services
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and plugin_key = ${input.pluginKey} and status = 'active'
      limit 1
    `.execute(this.db);
    const row = rows.rows[0];
    return row === undefined ? undefined : recordOf(row);
  }

  async findAny(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<PluginServiceRecord | undefined> {
    const rows = await sql<ServiceRow>`
      select ${SELECT_COLUMNS} from plugin_services
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and plugin_key = ${input.pluginKey}
      order by (status = 'active') desc, updated_at desc, id desc
      limit 1
    `.execute(this.db);
    const row = rows.rows[0];
    return row === undefined ? undefined : recordOf(row);
  }

  async upsertActive(trx: Trx, input: UpsertPluginServiceInput): Promise<PluginServiceRecord> {
    const rows = await sql<ServiceRow>`
      insert into plugin_services (
        public_id, org_id, namespace_id, plugin_key, plugin_version,
        endpoint, capabilities, status, created_by, created_at, updated_at
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.pluginKey},
        ${input.pluginVersion}, ${input.endpoint}, ${JSON.stringify(input.capabilities)}::jsonb,
        'active', ${input.createdBy}, now(), now()
      )
      on conflict (namespace_id, plugin_key) where status = 'active' do update set
        plugin_version = excluded.plugin_version,
        endpoint = excluded.endpoint,
        capabilities = excluded.capabilities,
        status = 'active',
        updated_at = now()
      returning ${SELECT_COLUMNS}
    `.execute(trx);
    return recordOf(rows.rows[0]!);
  }

  async lockActive(trx: Trx, input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<PluginServiceRecord | undefined> {
    const rows = await sql<ServiceRow>`
      select ${SELECT_COLUMNS} from plugin_services
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and plugin_key = ${input.pluginKey} and status = 'active'
      limit 1
      for update
    `.execute(trx);
    const row = rows.rows[0];
    return row === undefined ? undefined : recordOf(row);
  }

  async updateCapabilities(trx: Trx, input: {
    id: number;
    capabilities: Record<string, unknown>;
  }): Promise<PluginServiceRecord> {
    const rows = await sql<ServiceRow>`
      update plugin_services
      set capabilities = ${JSON.stringify(input.capabilities)}::jsonb, updated_at = now()
      where id = ${input.id}
      returning ${SELECT_COLUMNS}
    `.execute(trx);
    return recordOf(rows.rows[0]!);
  }
}
