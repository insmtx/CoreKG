import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  PluginRuntimeScope,
  PluginTokenRecord,
  PluginTokenStatus,
} from "../domain/plugin-service.js";
import type { InsertPluginTokenInput, PluginTokenRepository, Trx } from "../application/ports.js";

interface TokenRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  service_id: string;
  plugin_key: string;
  token_hash: string;
  scopes: PluginRuntimeScope[];
  expires_at: Date;
  revoked_at: Date | null;
  status: PluginTokenStatus;
  created_at: Date;
  updated_at: Date;
}

const recordOf = (row: TokenRow): PluginTokenRecord => ({
  id: Number(row.id),
  publicId: row.public_id,
  serviceId: Number(row.service_id),
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  pluginKey: row.plugin_key,
  tokenHash: row.token_hash,
  scopes: row.scopes ?? [],
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const SELECT_COLUMNS = sql`
  id, public_id, org_id, namespace_id, service_id, plugin_key, token_hash,
  scopes, expires_at, revoked_at, status, created_at, updated_at
`;

// The lookup joins the service row, so every column needs its own table alias.
const TOKEN_COLUMNS = sql`
  t.id, t.public_id, t.org_id, t.namespace_id, t.service_id, t.plugin_key, t.token_hash,
  t.scopes, t.expires_at, t.revoked_at, t.status, t.created_at, t.updated_at
`;

export class PostgresPluginTokenRepository implements PluginTokenRepository {
  constructor(private readonly db: Db) {}

  async findScoped(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
    publicId: string;
  }): Promise<PluginTokenRecord | undefined> {
    const rows = await sql<TokenRow>`
      select ${SELECT_COLUMNS} from plugin_service_tokens
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and plugin_key = ${input.pluginKey} and public_id = ${input.publicId}
      limit 1
    `.execute(this.db);
    const row = rows.rows[0];
    return row === undefined ? undefined : recordOf(row);
  }

  async findActiveByHash(input: {
    tokenHash: string;
    now: Date;
  }): Promise<PluginTokenRecord | undefined> {
    const rows = await sql<TokenRow>`
      select ${TOKEN_COLUMNS}
      from plugin_service_tokens t
      join plugin_services s on s.id = t.service_id
      where t.token_hash = ${input.tokenHash}
        and t.status = 'active' and t.revoked_at is null and t.expires_at > ${input.now}
        and s.status = 'active'
      limit 1
    `.execute(this.db);
    const row = rows.rows[0];
    return row === undefined ? undefined : recordOf(row);
  }

  async insert(trx: Trx, input: InsertPluginTokenInput): Promise<PluginTokenRecord> {
    const rows = await sql<TokenRow>`
      insert into plugin_service_tokens (
        public_id, org_id, namespace_id, service_id, plugin_key, token_hash,
        scopes, expires_at, status, created_by, created_at, updated_at
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${String(input.serviceId)},
        ${input.pluginKey}, ${input.tokenHash}, ${JSON.stringify(input.scopes)}::jsonb,
        ${input.expiresAt}, 'active', ${input.createdBy}, now(), now()
      )
      returning ${SELECT_COLUMNS}
    `.execute(trx);
    return recordOf(rows.rows[0]!);
  }

  async revoke(trx: Trx, input: { id: number; revokedAt: Date }): Promise<void> {
    await sql`
      update plugin_service_tokens
      set status = 'revoked', revoked_at = ${input.revokedAt}, updated_at = now()
      where id = ${String(input.id)} and status = 'active'
    `.execute(trx);
  }

  async revokeActiveForService(
    trx: Trx,
    input: { serviceId: number; revokedAt: Date },
  ): Promise<number> {
    const result = await sql`
      update plugin_service_tokens
      set status = 'revoked', revoked_at = ${input.revokedAt}, updated_at = now()
      where service_id = ${String(input.serviceId)} and status = 'active'
    `.execute(trx);
    return Number(result.numAffectedRows);
  }
}
