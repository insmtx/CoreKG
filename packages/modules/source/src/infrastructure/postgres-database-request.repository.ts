import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  DatabaseRequestAction,
  DatabaseRequestKind,
  DatabaseRequestStatus,
} from "../domain/database-request.js";
import type {
  DatabaseQueryRequest,
  DatabaseRequestInsertInput,
  DatabaseRequestRepository,
  DatabaseRequestView,
} from "../application/database-request-ports.js";
import type { Trx } from "../application/ports.js";

const TTL_MS = 5 * 60 * 1000;

interface RequestRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  connection_id: string | null;
  api_key_id: string;
  request_kind: DatabaseRequestKind;
  action: DatabaseRequestAction | null;
  reason: string;
  sql: string;
  params: unknown;
  params_text: string;
  target_hash: string;
  status: DatabaseRequestStatus;
  answer: unknown;
  response_expires_at: Date | null;
  resolved_by: string | null;
  resolved_at: Date | null;
  consumed_at: Date | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

interface RequestViewRow extends RequestRow {
  api_key_public_id: string;
  api_key_name: string;
  connection_public_id: string | null;
  connection_name: string | null;
}

const paramsOf = (value: unknown): unknown[] => {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const answerOf = (value: unknown): unknown | null => {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  return value;
};

const requestOf = (row: RequestRow): DatabaseQueryRequest => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  connectionId: row.connection_id === null ? null : Number(row.connection_id),
  apiKeyId: Number(row.api_key_id),
  requestKind: row.request_kind,
  action: row.action,
  reason: row.reason,
  sql: row.sql,
  params: paramsOf(row.params),
  paramsText: row.params_text,
  targetHash: row.target_hash,
  status: row.status,
  answer: answerOf(row.answer),
  responseExpiresAt: row.response_expires_at,
  resolvedBy: row.resolved_by === null ? null : Number(row.resolved_by),
  resolvedAt: row.resolved_at,
  consumedAt: row.consumed_at,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const viewOf = (row: RequestViewRow): DatabaseRequestView => ({
  ...requestOf(row),
  apiKeyPublicId: row.api_key_public_id,
  apiKeyName: row.api_key_name,
  connectionPublicId: row.connection_public_id,
  connectionName: row.connection_name,
});

export class PostgresDatabaseRequestRepository implements DatabaseRequestRepository {
  constructor(private readonly db: Db) {}

  async expireStale(
    trx: Trx,
    apiKeyId: number,
    now: Date,
    responseExpiresAt: Date,
  ): Promise<void> {
    await sql`
      update database_query_requests
      set
        status = case when status = 'pending' then 'unavailable' else 'unknown' end,
        answer = case when status = 'executing' then '{"retry":false}'::jsonb else null end,
        response_expires_at = case when status = 'executing' then ${responseExpiresAt}::timestamptz else null end,
        updated_at = ${now}
      where api_key_id = ${apiKeyId}
        and (
          (status = 'pending' and expires_at <= ${now})
          or (status = 'executing' and expires_at <= ${now})
        )
    `.execute(trx);
  }

  async countOutstanding(trx: Trx, orgId: number, now: Date): Promise<number> {
    const result = await sql<{ count: string }>`
      select count(*)::int as count
      from database_query_requests
      where org_id = ${orgId}
        and (
          (status = 'pending' and expires_at > ${now})
          or status = 'executing'
          or (
            status in ('granted', 'completed', 'denied', 'failed', 'unknown')
            and answer is not null
            and consumed_at is null
            and response_expires_at is not null
            and response_expires_at > ${now}
          )
        )
    `.execute(trx);
    return Number(result.rows[0]?.count ?? 0);
  }

  async insert(
    trx: Trx,
    input: DatabaseRequestInsertInput,
  ): Promise<DatabaseQueryRequest | undefined> {
    try {
      const result = await sql<RequestRow>`
        insert into database_query_requests (
          public_id, org_id, namespace_id, connection_id, api_key_id,
          request_kind, action, reason, sql, params, params_text, target_hash,
          status, expires_at, created_at, updated_at
        ) values (
          ${input.publicId}, ${input.orgId}, ${input.namespaceId},
          ${input.connectionId}, ${input.apiKeyId},
          ${input.requestKind}, ${input.action}, ${input.reason}, ${input.sql},
          ${JSON.stringify(input.params)}::jsonb, ${input.paramsText},
          ${input.targetHash}, 'pending', ${input.expiresAt}, ${input.now}, ${input.now}
        )
        returning *
      `.execute(trx);
      return requestOf(result.rows[0]!);
    } catch (error) {
      if (uniqueViolation(error, "uk_database_query_requests_active_key")) {
        return undefined;
      }
      throw error;
    }
  }

  async findScope(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseQueryRequest | undefined> {
    const result = await sql<RequestRow>`
      select * from database_query_requests
      where org_id = ${orgId}
        and namespace_id = ${namespaceId}
        and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : requestOf(result.rows[0]);
  }

  async findView(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseRequestView | undefined> {
    const result = await sql<RequestViewRow>`
      select
        r.*,
        k.public_id as api_key_public_id,
        k.name as api_key_name,
        c.public_id as connection_public_id,
        c.name as connection_name
      from database_query_requests r
      join api_keys k on k.id = r.api_key_id
      left join database_connections c on c.id = r.connection_id
      where r.org_id = ${orgId}
        and r.namespace_id = ${namespaceId}
        and r.public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : viewOf(result.rows[0]);
  }

  async listViews(
    orgId: number,
    namespaceId: number,
    status: DatabaseRequestStatus,
    now: Date,
  ): Promise<DatabaseRequestView[]> {
    const result = await sql<RequestViewRow>`
      select
        r.*,
        k.public_id as api_key_public_id,
        k.name as api_key_name,
        c.public_id as connection_public_id,
        c.name as connection_name
      from database_query_requests r
      join api_keys k on k.id = r.api_key_id
      left join database_connections c on c.id = r.connection_id
      where r.org_id = ${orgId}
        and r.namespace_id = ${namespaceId}
        and r.status = ${status}
        ${status === "pending" ? sql`and r.expires_at > ${now}` : sql``}
      order by r.created_at desc, r.id desc
    `.execute(this.db);
    return result.rows.map(viewOf);
  }

  async claimPending(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      publicId: string;
      actorId: number;
      now: Date;
      executingUntil: Date;
    },
  ): Promise<DatabaseQueryRequest | undefined> {
    const result = await sql<RequestRow>`
      update database_query_requests
      set
        status = 'executing',
        expires_at = ${input.executingUntil},
        resolved_by = ${input.actorId},
        resolved_at = ${input.now},
        updated_at = ${input.now}
      where org_id = ${input.orgId}
        and namespace_id = ${input.namespaceId}
        and public_id = ${input.publicId}
        and status = 'pending'
        and expires_at > ${input.now}
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : requestOf(result.rows[0]);
  }

  async finish(
    trx: Trx,
    id: number,
    input: {
      status: DatabaseRequestStatus;
      answer: unknown | null;
      responseExpiresAt: Date | null;
      now: Date;
    },
  ): Promise<void> {
    await sql`
      update database_query_requests
      set
        status = ${input.status},
        answer = ${
          input.answer === null || input.answer === undefined
            ? null
            : JSON.stringify(input.answer)
        }::jsonb,
        response_expires_at = ${input.responseExpiresAt},
        updated_at = ${input.now}
      where id = ${id}
    `.execute(trx);
  }

  async findForApiKey(
    orgId: number,
    apiKeyId: number,
    publicId: string,
  ): Promise<DatabaseQueryRequest | undefined> {
    const result = await sql<RequestRow>`
      select * from database_query_requests
      where org_id = ${orgId}
        and api_key_id = ${apiKeyId}
        and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : requestOf(result.rows[0]);
  }

  async consumeAnswer(trx: Trx, id: number, now: Date): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update database_query_requests
      set consumed_at = ${now}, updated_at = ${now}
      where id = ${id}
        and consumed_at is null
        and answer is not null
        and status in ('granted', 'completed', 'denied', 'failed', 'unknown')
        and response_expires_at is not null
        and response_expires_at > ${now}
      returning id
    `.execute(trx);
    return result.rows.length > 0;
  }

  async markStaleExecuting(
    trx: Trx,
    input: {
      orgId: number;
      apiKeyId: number;
      publicId: string;
      now: Date;
      answer: unknown;
      responseExpiresAt: Date;
    },
  ): Promise<DatabaseQueryRequest | undefined> {
    const result = await sql<RequestRow>`
      update database_query_requests
      set
        status = 'unknown',
        answer = ${JSON.stringify(input.answer)}::jsonb,
        response_expires_at = ${input.responseExpiresAt},
        updated_at = ${input.now}
      where org_id = ${input.orgId}
        and api_key_id = ${input.apiKeyId}
        and public_id = ${input.publicId}
        and status = 'executing'
        and expires_at <= ${input.now}
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : requestOf(result.rows[0]!);
  }

  async invalidateForApiKey(trx: Trx, apiKeyId: number, now: Date): Promise<void> {
    await sql`
      update database_query_requests
      set
        status = 'unavailable',
        answer = null,
        response_expires_at = null,
        updated_at = ${now}
      where api_key_id = ${apiKeyId}
        and (
          status = 'pending'
          or (
            status in ('granted', 'completed', 'denied', 'failed', 'unknown')
            and answer is not null
            and consumed_at is null
          )
        )
    `.execute(trx);
  }

  async completeAccessRequest(
    trx: Trx,
    input: {
      requestPublicId: string;
      apiKeyId: number;
      connectionId: number;
      now: Date;
    },
  ): Promise<void> {
    const connection = await sql<{ public_id: string; name: string }>`
      select public_id, name from database_connections where id = ${input.connectionId}
    `.execute(trx);
    const row = connection.rows[0];
    if (row === undefined) {
      return;
    }
    const answer = {
      connection: { id: row.public_id, name: row.name },
    };
    await sql`
      update database_query_requests
      set
        status = 'granted',
        answer = ${JSON.stringify(answer)}::jsonb,
        response_expires_at = ${new Date(input.now.getTime() + TTL_MS)},
        resolved_at = coalesce(resolved_at, ${input.now}),
        updated_at = ${input.now}
      where public_id = ${input.requestPublicId}
        and api_key_id = ${input.apiKeyId}
        and connection_id is null
        and request_kind = 'access'
        and status in ('pending', 'unavailable')
        and answer is null
        and consumed_at is null
        and expires_at > ${input.now}
    `.execute(trx);
  }
}

function uniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as { code?: string; constraint?: string };
  return candidate.code === "23505" && candidate.constraint === constraint;
}
