import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthRepository } from "../application/ports/auth-repository.js";
import {
  apiKeyPrefix,
  hashToken,
  type ApiKey,
  type CliSession,
  type OAuthState,
  type PendingRegistration,
  type Principal,
} from "../domain/auth.js";

interface ApiKeyRow {
  id: string;
  public_id: string;
  org_id: string;
  uin_id: string | null;
  name: string;
  key_prefix: string;
  key_hash: string;
  status: string;
  expires_at: Date | null;
  created_at: Date;
}

interface PrincipalRow {
  api_key_id: string;
  org_id: string;
  user_id: string;
  uin_id: string;
  employee_id: string;
  sys_role: string;
  org_public_id: string;
  user_public_id: string;
}

interface PendingRow {
  id: string;
  provider: string;
  profile: unknown;
  issuer: string;
}

interface OAuthStateRow {
  id: string;
  provider: string;
  domain_name: string | null;
  redirect_uri: string;
}

interface CliSessionRow {
  id: string;
  user_code: string;
  user_id: string | null;
  status: string;
  api_key_id: string | null;
  expires_at: Date;
}

const API_KEY_COLUMNS = sql`
  id, public_id, org_id, uin_id, name, key_prefix, key_hash, status, expires_at, created_at
`;

export class PostgresAuthRepository implements AuthRepository {
  constructor(private readonly db: Db) {}

  async findPrincipalByKeyHash(keyHash: string): Promise<Principal | undefined> {
    const result = await sql<PrincipalRow>`
      select k.id as api_key_id, k.org_id, k.created_by as user_id, k.uin_id,
             e.id as employee_id, e.sys_role,
             o.public_id as org_public_id, us.public_id as user_public_id
      from api_keys k
      join user_identifications u on u.id = k.uin_id
      join employees e on e.org_id = k.org_id and e.user_id = k.created_by
      join organizations o on o.id = k.org_id
      join users us on us.id = k.created_by
      where k.key_hash = ${keyHash}
        and k.status = 'active'
        and k.created_by is not null
        and k.uin_id is not null
        and (k.expires_at is null or k.expires_at > now())
        and u.org_id = k.org_id
        and u.user_id = k.created_by
        and u.status = 'normal'
        and e.status = 'active'
        and o.status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : {
          kind: "api_key",
          apiKeyId: Number(row.api_key_id),
          orgId: Number(row.org_id),
          userId: Number(row.user_id),
          uinId: Number(row.uin_id),
          employeeId: Number(row.employee_id),
          sysRole: row.sys_role as NonNullable<Principal["sysRole"]>,
          orgPublicId: row.org_public_id,
          userPublicId: row.user_public_id,
        };
  }

  async findPrincipalByUinId(uinId: Id): Promise<Principal | undefined> {
    const result = await sql<PrincipalRow>`
      select u.org_id, u.user_id, u.id as uin_id, e.id as employee_id, e.sys_role,
             o.public_id as org_public_id, us.public_id as user_public_id
      from user_identifications u
      join employees e on e.org_id = u.org_id and e.user_id = u.user_id
      join organizations o on o.id = u.org_id
      join users us on us.id = u.user_id
      where u.id = ${uinId}
        and u.status = 'normal'
        and u.org_id is not null
        and e.status = 'active'
        and o.status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : {
          kind: "user",
          orgId: Number(row.org_id),
          userId: Number(row.user_id),
          uinId: Number(row.uin_id),
          employeeId: Number(row.employee_id),
          sysRole: row.sys_role as NonNullable<Principal["sysRole"]>,
          orgPublicId: row.org_public_id,
          userPublicId: row.user_public_id,
        };
  }

  async createApiKey(input: {
    orgId: Id;
    userId: Id;
    uinId: Id;
    name: string;
    plaintext: string;
    expiresAt?: Date;
  }): Promise<ApiKey> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<ApiKeyRow>`
        insert into api_keys (
          public_id, org_id, name, key_prefix, key_hash, created_by, uin_id, expires_at
        )
        values (
          ${publicId},
          ${input.orgId},
          ${input.name},
          ${apiKeyPrefix(input.plaintext)},
          ${hashToken(input.plaintext)},
          ${input.userId},
          ${input.uinId},
          ${input.expiresAt ?? null}
        )
        on conflict (public_id) do nothing
        returning ${API_KEY_COLUMNS}
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toApiKey(row);
    });
  }

  async listApiKeys(orgId: Id): Promise<ApiKey[]> {
    const result = await sql<ApiKeyRow>`
      select ${API_KEY_COLUMNS} from api_keys where org_id = ${orgId} order by created_at desc
    `.execute(this.db);
    return result.rows.map(toApiKey);
  }

  async disableApiKey(orgId: Id, publicId: string): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update api_keys set status = 'disabled'
      where org_id = ${orgId} and public_id = ${publicId} and status = 'active'
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async upsertRefreshToken(userId: Id, tokenHash: string, expiresAt: Date): Promise<void> {
    await sql`
      insert into refresh_tokens (user_id, token_hash, expires_at)
      values (${userId}, ${tokenHash}, ${expiresAt})
      on conflict (user_id) do update set
        token_hash = excluded.token_hash,
        expires_at = excluded.expires_at,
        created_at = now()
    `.execute(this.db);
  }

  async hasRefreshToken(userId: Id, tokenHash: string): Promise<boolean> {
    const result = await sql<{ id: string }>`
      select id from refresh_tokens
      where user_id = ${userId} and token_hash = ${tokenHash} and expires_at > now()
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async consumeRefreshToken(userId: Id, tokenHash: string): Promise<boolean> {
    const result = await sql<{ id: string }>`
      delete from refresh_tokens
      where user_id = ${userId} and token_hash = ${tokenHash} and expires_at > now()
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async insertVerificationCode(input: {
    scene: string;
    channel: "email" | "phone";
    identifier: string;
    codeHash: string;
    expiresAt: Date;
  }): Promise<void> {
    await sql`
      insert into verification_codes (scene, channel, identifier, code_hash, expires_at)
      values (${input.scene}, ${input.channel}, ${input.identifier}, ${input.codeHash}, ${input.expiresAt})
    `.execute(this.db);
  }

  async consumeVerificationCode(input: {
    scene: string;
    channel: "email" | "phone";
    identifier: string;
    codeHash: string;
  }): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update verification_codes set consumed_at = now()
      where scene = ${input.scene}
        and channel = ${input.channel}
        and identifier = ${input.identifier}
        and code_hash = ${input.codeHash}
        and consumed_at is null
        and expires_at > now()
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async incrementAttempt(key: string, windowSeconds: number): Promise<number> {
    const result = await sql<{ count: number }>`
      insert into auth_attempts ("key", "count", window_start)
      values (${key}, 1, now())
      on conflict ("key") do update set
        "count" = case
          when auth_attempts.window_start < now() - make_interval(secs => ${windowSeconds})
          then 1
          else auth_attempts."count" + 1
        end,
        window_start = case
          when auth_attempts.window_start < now() - make_interval(secs => ${windowSeconds})
          then now()
          else auth_attempts.window_start
        end
      returning "count"
    `.execute(this.db);
    return Number(result.rows[0]?.count ?? 0);
  }

  async resetAttempt(key: string): Promise<void> {
    await sql`delete from auth_attempts where "key" = ${key}`.execute(this.db);
  }

  async createPendingRegistration(input: {
    tokenHash: string;
    provider: string;
    profile: unknown;
    issuer: string;
    expiresAt: Date;
  }): Promise<void> {
    await sql`
      insert into pending_registrations (token_hash, provider, profile, issuer, expires_at)
      values (
        ${input.tokenHash},
        ${input.provider},
        ${JSON.stringify(input.profile)}::jsonb,
        ${input.issuer},
        ${input.expiresAt}
      )
    `.execute(this.db);
  }

  async consumePendingRegistration(tokenHash: string): Promise<PendingRegistration | undefined> {
    const result = await sql<PendingRow>`
      delete from pending_registrations
      where token_hash = ${tokenHash} and expires_at > now()
      returning id, provider, profile, issuer
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : { id: Number(row.id), provider: row.provider, profile: row.profile, issuer: row.issuer };
  }

  async createOAuthState(input: {
    stateHash: string;
    provider: string;
    domainName: string;
    redirectUri: string;
    expiresAt: Date;
  }): Promise<void> {
    await sql`
      insert into oauth_states (state_hash, provider, domain_name, redirect_uri, expires_at)
      values (
        ${input.stateHash},
        ${input.provider},
        ${input.domainName},
        ${input.redirectUri},
        ${input.expiresAt}
      )
    `.execute(this.db);
  }

  async consumeOAuthState(stateHash: string): Promise<OAuthState | undefined> {
    const result = await sql<OAuthStateRow>`
      delete from oauth_states
      where state_hash = ${stateHash} and expires_at > now()
      returning id, provider, domain_name, redirect_uri
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : {
          id: Number(row.id),
          provider: row.provider,
          domainName: row.domain_name,
          redirectUri: row.redirect_uri,
        };
  }

  async createCliSession(input: {
    deviceCodeHash: string;
    userCode: string;
    expiresAt: Date;
  }): Promise<void> {
    await sql`
      insert into cli_auth_sessions (device_code_hash, user_code, expires_at)
      values (${input.deviceCodeHash}, ${input.userCode}, ${input.expiresAt})
    `.execute(this.db);
  }

  async findCliSessionByDeviceCode(hash: string): Promise<CliSession | undefined> {
    const result = await sql<CliSessionRow>`
      select id, user_code, user_id, status, api_key_id, expires_at
      from cli_auth_sessions
      where device_code_hash = ${hash} and expires_at > now()
    `.execute(this.db);
    return toCliSession(result.rows[0]);
  }

  async findCliSessionByUserCode(userCode: string): Promise<CliSession | undefined> {
    const result = await sql<CliSessionRow>`
      select id, user_code, user_id, status, api_key_id, expires_at
      from cli_auth_sessions
      where user_code = ${userCode} and expires_at > now()
    `.execute(this.db);
    return toCliSession(result.rows[0]);
  }

  async approveCliSession(
    userCode: string,
    userId: Id,
    apiKeyId: Id,
    apiKeyPlaintext: string,
  ): Promise<void> {
    await sql`
      update cli_auth_sessions
      set status = 'approved', user_id = ${userId}, api_key_id = ${apiKeyId},
          api_key_plaintext = ${apiKeyPlaintext}
      where user_code = ${userCode} and status = 'pending' and expires_at > now()
    `.execute(this.db);
  }

  async denyCliSession(userCode: string, userId: Id): Promise<void> {
    await sql`
      update cli_auth_sessions
      set status = 'denied', user_id = ${userId}
      where user_code = ${userCode} and status = 'pending' and expires_at > now()
    `.execute(this.db);
  }

  async takeApprovedCliKey(deviceCodeHash: string): Promise<string | undefined> {
    const result = await sql<{ api_key_plaintext: string }>`
      update cli_auth_sessions
      set status = 'denied', api_key_plaintext = null
      where device_code_hash = ${deviceCodeHash}
        and status = 'approved'
        and api_key_plaintext is not null
      returning api_key_plaintext
    `.execute(this.db);
    return result.rows[0]?.api_key_plaintext;
  }
}

function toApiKey(row: ApiKeyRow): ApiKey {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    uinId: row.uin_id === null ? null : Number(row.uin_id),
    name: row.name,
    keyPrefix: row.key_prefix,
    keyHash: row.key_hash,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function toCliSession(row: CliSessionRow | undefined): CliSession | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    userCode: row.user_code,
    userId: row.user_id === null ? null : Number(row.user_id),
    status: row.status,
    apiKeyId: row.api_key_id === null ? null : Number(row.api_key_id),
    expiresAt: row.expires_at,
  };
}
