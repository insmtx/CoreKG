import { sql, type RawBuilder } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  CreateLoginSettingInput,
  LoginSettingRepository,
  UpdateLoginSettingInput,
} from "../application/ports/login-setting-repository.js";
import type {
  IntegrationKind,
  IntegrationSetting,
  JwtSetting,
  LoginSetting,
} from "../domain/login-setting.js";

interface LoginSettingRow {
  id: string;
  public_id: string;
  domain_name: string;
  path: string | null;
  env: string | null;
  is_enable_wechat: boolean;
  is_enable_wechatcom: boolean;
  is_enable_phone: boolean;
  is_enable_email: boolean;
  is_enable_password: boolean;
  title: string | null;
  image_url: string | null;
  app_id: string | null;
  app_id_com: string | null;
  agent_id: string | null;
  allow_register: boolean;
  issuer: string;
  auth_key: string | null;
  login_url: string | null;
  github_client_id: string | null;
  config: Record<string, unknown>;
  status: string;
}

interface JwtSettingRow {
  id: string;
  issuer: string;
  secret: string;
  expire_seconds: number;
  audience: string;
  status: string;
}

interface IntegrationSettingRow {
  id: string;
  kind: string;
  config: Record<string, unknown>;
  status: string;
}

const LOGIN_SETTING_COLUMNS = sql`
  id, public_id, domain_name, path, env, is_enable_wechat, is_enable_wechatcom,
  is_enable_phone, is_enable_email, is_enable_password, title, image_url, app_id,
  app_id_com, agent_id, allow_register, issuer, auth_key, login_url, github_client_id,
  config, status
`;

/** `undefined` leaves the column unchanged; `null` clears it. */
function assign(column: string, value: unknown): RawBuilder<unknown> {
  return sql`${sql.id(column)} = case when ${value === undefined} then ${sql.id(column)} else ${value ?? null} end`;
}

export class PostgresLoginSettingRepository implements LoginSettingRepository {
  constructor(private readonly db: Db) {}

  async findLoginSetting(
    domainName: string,
    path: string | undefined,
  ): Promise<LoginSetting | undefined> {
    const result = await sql<LoginSettingRow>`
      select ${LOGIN_SETTING_COLUMNS} from login_settings
      where domain_name = ${domainName}
        and status = 'active'
        and (path is null or path = '' or ${path ?? ""} like path || '%')
      order by length(coalesce(path, '')) desc, id
      limit 1
    `.execute(this.db);
    return toLoginSetting(result.rows[0]);
  }

  async listLoginSettings(): Promise<LoginSetting[]> {
    const result = await sql<LoginSettingRow>`
      select ${LOGIN_SETTING_COLUMNS} from login_settings order by domain_name, path
    `.execute(this.db);
    return result.rows.map(toLoginSetting).filter((row): row is LoginSetting => row !== undefined);
  }

  async createLoginSetting(input: CreateLoginSettingInput): Promise<LoginSetting> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<LoginSettingRow>`
        insert into login_settings (
          public_id, domain_name, path, env, is_enable_wechat, is_enable_wechatcom,
          is_enable_phone, is_enable_email, is_enable_password, title, image_url, app_id,
          app_id_com, agent_id, allow_register, issuer, auth_key, login_url, github_client_id,
          config
        )
        values (
          ${publicId},
          ${input.domainName},
          ${input.path ?? null},
          ${input.env ?? null},
          ${input.isEnableWechat},
          ${input.isEnableWechatcom},
          ${input.isEnablePhone},
          ${input.isEnableEmail},
          ${input.isEnablePassword},
          ${input.title ?? null},
          ${input.imageUrl ?? null},
          ${input.appId ?? null},
          ${input.appIdCom ?? null},
          ${input.agentId ?? null},
          ${input.allowRegister},
          ${input.issuer},
          ${input.authKey ?? null},
          ${input.loginUrl ?? null},
          ${input.githubClientId ?? null},
          ${JSON.stringify(input.config)}::jsonb
        )
        on conflict (public_id) do nothing
        returning ${LOGIN_SETTING_COLUMNS}
      `.execute(this.db);
      return toLoginSetting(result.rows[0]);
    });
  }

  async updateLoginSetting(id: Id, input: UpdateLoginSettingInput): Promise<LoginSetting> {
    const updates = [
      assign("domain_name", input.domainName),
      assign("path", input.path),
      assign("env", input.env),
      assign("is_enable_wechat", input.isEnableWechat),
      assign("is_enable_wechatcom", input.isEnableWechatcom),
      assign("is_enable_phone", input.isEnablePhone),
      assign("is_enable_email", input.isEnableEmail),
      assign("is_enable_password", input.isEnablePassword),
      assign("title", input.title),
      assign("image_url", input.imageUrl),
      assign("app_id", input.appId),
      assign("app_id_com", input.appIdCom),
      assign("agent_id", input.agentId),
      assign("allow_register", input.allowRegister),
      assign("issuer", input.issuer),
      assign("auth_key", input.authKey),
      assign("login_url", input.loginUrl),
      assign("github_client_id", input.githubClientId),
      assign("status", input.status),
    ];
    if (input.config !== undefined) {
      updates.push(sql`config = ${JSON.stringify(input.config)}::jsonb`);
    }
    const result = await sql<LoginSettingRow>`
      update login_settings set ${sql.join(updates, sql`, `)}, updated_at = now()
      where id = ${id}
      returning ${LOGIN_SETTING_COLUMNS}
    `.execute(this.db);
    const setting = toLoginSetting(result.rows[0]);
    if (setting === undefined) {
      throw new Error("login setting not found");
    }
    return setting;
  }

  async deleteLoginSetting(id: Id): Promise<void> {
    await sql`delete from login_settings where id = ${id}`.execute(this.db);
  }

  async findJwtSetting(issuer: string): Promise<JwtSetting | undefined> {
    const result = await sql<JwtSettingRow>`
      select id, issuer, secret, expire_seconds, audience, status
      from jwt_settings where issuer = ${issuer} and status = 'active'
    `.execute(this.db);
    return toJwtSetting(result.rows[0]);
  }

  async listJwtSettings(): Promise<JwtSetting[]> {
    const result = await sql<JwtSettingRow>`
      select id, issuer, secret, expire_seconds, audience, status
      from jwt_settings order by issuer
    `.execute(this.db);
    return result.rows.map(toJwtSetting).filter((row): row is JwtSetting => row !== undefined);
  }

  async upsertJwtSetting(input: JwtSetting): Promise<JwtSetting> {
    const result = await sql<JwtSettingRow>`
      insert into jwt_settings (issuer, secret, expire_seconds, audience, status)
      values (${input.issuer}, ${input.secret}, ${input.expireSeconds}, 'user', ${input.status})
      on conflict (issuer) do update set
        secret = excluded.secret,
        expire_seconds = excluded.expire_seconds,
        audience = excluded.audience,
        status = excluded.status,
        updated_at = now()
      returning id, issuer, secret, expire_seconds, audience, status
    `.execute(this.db);
    const setting = toJwtSetting(result.rows[0]);
    if (setting === undefined) {
      throw new Error("jwt setting not written");
    }
    return setting;
  }

  async findIntegrationSetting(kind: IntegrationKind): Promise<IntegrationSetting | undefined> {
    const result = await sql<IntegrationSettingRow>`
      select id, kind, config, status from integration_settings where kind = ${kind}
    `.execute(this.db);
    return toIntegrationSetting(result.rows[0]);
  }

  async listIntegrationSettings(): Promise<IntegrationSetting[]> {
    const result = await sql<IntegrationSettingRow>`
      select id, kind, config, status from integration_settings order by kind
    `.execute(this.db);
    return result.rows
      .map(toIntegrationSetting)
      .filter((row): row is IntegrationSetting => row !== undefined);
  }

  async upsertIntegrationSetting(
    kind: IntegrationKind,
    config: unknown,
  ): Promise<IntegrationSetting> {
    const result = await sql<IntegrationSettingRow>`
      insert into integration_settings (kind, config)
      values (${kind}, ${JSON.stringify(config)}::jsonb)
      on conflict (kind) do update set config = excluded.config, updated_at = now()
      returning id, kind, config, status
    `.execute(this.db);
    const setting = toIntegrationSetting(result.rows[0]);
    if (setting === undefined) {
      throw new Error("integration setting not written");
    }
    return setting;
  }
}

function toLoginSetting(row: LoginSettingRow | undefined): LoginSetting | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    publicId: row.public_id,
    domainName: row.domain_name,
    path: row.path,
    env: row.env,
    isEnableWechat: row.is_enable_wechat,
    isEnableWechatcom: row.is_enable_wechatcom,
    isEnablePhone: row.is_enable_phone,
    isEnableEmail: row.is_enable_email,
    isEnablePassword: row.is_enable_password,
    title: row.title,
    imageUrl: row.image_url,
    appId: row.app_id,
    appIdCom: row.app_id_com,
    agentId: row.agent_id,
    allowRegister: row.allow_register,
    issuer: row.issuer,
    authKey: row.auth_key,
    loginUrl: row.login_url,
    githubClientId: row.github_client_id,
    config: row.config,
    status: row.status,
  };
}

function toJwtSetting(row: JwtSettingRow | undefined): JwtSetting | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    issuer: row.issuer,
    secret: row.secret,
    expireSeconds: row.expire_seconds,
    audience: "user",
    status: row.status,
  };
}

function toIntegrationSetting(
  row: IntegrationSettingRow | undefined,
): IntegrationSetting | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    kind: row.kind as IntegrationKind,
    config: row.config,
    status: row.status,
  };
}
