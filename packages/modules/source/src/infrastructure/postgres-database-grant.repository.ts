import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type {
  DatabaseConnectionGrant,
  DatabaseGrantLevel,
  DatabaseGrantStatus,
} from "../domain/database-grant.js";
import type { DatabaseGrantRepository } from "../application/database-grant-ports.js";
import type { Trx } from "../application/ports.js";

interface GrantRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  connection_id: string;
  api_key_id: string | null;
  level: DatabaseGrantLevel;
  status: DatabaseGrantStatus;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const grantOf = (row: GrantRow): DatabaseConnectionGrant => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  connectionId: Number(row.connection_id),
  apiKeyId: row.api_key_id === null ? null : Number(row.api_key_id),
  level: row.level,
  status: row.status,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class PostgresDatabaseGrantRepository implements DatabaseGrantRepository {
  constructor(private readonly db: Db) {}

  async listActiveByConnection(
    orgId: number,
    namespaceId: number,
    connectionId: number,
  ): Promise<DatabaseConnectionGrant[]> {
    const result = await sql<GrantRow>`
      select * from database_connection_grants
      where org_id = ${orgId}
        and namespace_id = ${namespaceId}
        and connection_id = ${connectionId}
        and status = 'active'
      order by api_key_id nulls first, id
    `.execute(this.db);
    return result.rows.map(grantOf);
  }

  async upsertDefault(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      connectionId: number;
      level: Exclude<DatabaseGrantLevel, "none">;
      actorId: number;
    },
  ): Promise<DatabaseConnectionGrant> {
    const result = await sql<GrantRow>`
      insert into database_connection_grants (
        public_id, org_id, namespace_id, connection_id, api_key_id,
        level, status, created_by
      ) values (
        ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.connectionId}, null,
        ${input.level}, 'active', ${input.actorId}
      )
      on conflict (connection_id) where api_key_id is null and status = 'active'
      do update set
        level = excluded.level,
        created_by = excluded.created_by,
        updated_at = now()
      returning *
    `.execute(trx);
    return grantOf(result.rows[0]!);
  }

  async removeDefault(
    trx: Trx,
    input: { orgId: number; namespaceId: number; connectionId: number },
  ): Promise<void> {
    await sql`
      update database_connection_grants
      set status = 'archived', updated_at = now()
      where org_id = ${input.orgId}
        and namespace_id = ${input.namespaceId}
        and connection_id = ${input.connectionId}
        and api_key_id is null
        and status = 'active'
    `.execute(trx);
  }

  async upsertOverride(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      connectionId: number;
      apiKeyId: number;
      level: DatabaseGrantLevel;
      actorId: number;
    },
  ): Promise<DatabaseConnectionGrant> {
    const result = await sql<GrantRow>`
      insert into database_connection_grants (
        public_id, org_id, namespace_id, connection_id, api_key_id,
        level, status, created_by
      ) values (
        ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.connectionId},
        ${input.apiKeyId}, ${input.level}, 'active', ${input.actorId}
      )
      on conflict (connection_id, api_key_id)
        where api_key_id is not null and status = 'active'
      do update set
        level = excluded.level,
        created_by = excluded.created_by,
        updated_at = now()
      returning *
    `.execute(trx);
    return grantOf(result.rows[0]!);
  }

  async removeOverride(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      connectionId: number;
      apiKeyId: number;
    },
  ): Promise<void> {
    await sql`
      update database_connection_grants
      set status = 'archived', updated_at = now()
      where org_id = ${input.orgId}
        and namespace_id = ${input.namespaceId}
        and connection_id = ${input.connectionId}
        and api_key_id = ${input.apiKeyId}
        and status = 'active'
    `.execute(trx);
  }
}
