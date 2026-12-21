import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { NamespacePluginRecord, PluginStatus } from "../domain/namespace-plugin.js";
import type {
  NamespacePluginRepository,
  Trx,
  UpsertNamespacePluginInput,
} from "../application/ports.js";

interface PluginRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  plugin_key: string;
  plugin_version: string;
  enabled: boolean;
  config: unknown;
  config_hash: string;
  status: PluginStatus;
}

const recordOf = (row: PluginRow): NamespacePluginRecord => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  pluginKey: row.plugin_key,
  pluginVersion: row.plugin_version,
  enabled: row.enabled,
  config: row.config,
  configHash: row.config_hash,
  status: row.status,
});

// Every read pushes down org_id + namespace_id; no fetch-then-filter.
const SELECT_COLUMNS = sql`
  id, public_id, org_id, namespace_id, plugin_key, plugin_version,
  enabled, config, config_hash, status
`;

export class PostgresNamespacePluginRepository implements NamespacePluginRepository {
  constructor(private readonly db: Db) {}

  async listActive(input: {
    orgId: number;
    namespaceId: number;
  }): Promise<NamespacePluginRecord[]> {
    const rows = await sql<PluginRow>`
      select ${SELECT_COLUMNS} from namespace_plugins
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId} and status = 'active'
    `.execute(this.db);
    return rows.rows.map(recordOf);
  }

  async findActive(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<NamespacePluginRecord | undefined> {
    const rows = await sql<PluginRow>`
      select ${SELECT_COLUMNS} from namespace_plugins
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and plugin_key = ${input.pluginKey} and status = 'active'
      limit 1
    `.execute(this.db);
    const row = rows.rows[0];
    return row === undefined ? undefined : recordOf(row);
  }

  async upsert(trx: Trx, input: UpsertNamespacePluginInput): Promise<NamespacePluginRecord> {
    const rows = await sql<PluginRow>`
      insert into namespace_plugins (
        public_id, org_id, namespace_id, plugin_key, plugin_version,
        enabled, config, config_hash, status, created_by, created_at, updated_at
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.pluginKey},
        ${input.pluginVersion}, ${input.enabled}, ${JSON.stringify(input.config)}::jsonb,
        ${input.configHash}, 'active', ${input.createdBy}, now(), now()
      )
      on conflict (namespace_id, plugin_key) do update set
        plugin_version = excluded.plugin_version,
        enabled = excluded.enabled,
        config = excluded.config,
        config_hash = excluded.config_hash,
        status = 'active',
        updated_at = now()
      returning ${SELECT_COLUMNS}
    `.execute(trx);
    return recordOf(rows.rows[0]!);
  }
}
