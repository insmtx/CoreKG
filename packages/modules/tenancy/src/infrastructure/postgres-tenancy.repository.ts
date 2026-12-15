import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { TenancyRepository } from "../application/ports.js";
import {
  apiKeyPrefix,
  hashApiKey,
  type Namespace,
  type Organization,
  type Principal,
  type SysRole,
  type User,
} from "../domain/tenancy.js";

interface OrganizationRow {
  id: string;
  public_id: string;
  name: string;
  status: string;
}

interface UserRow {
  id: string;
  public_id: string;
  org_id: string | null;
  email: string | null;
  phone: string | null;
  display_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  password_hash: string | null;
  password_changed: boolean;
  last_login_at: Date | null;
  status: string;
}

interface NamespaceRow {
  id: string;
  public_id: string;
  org_id: string;
  name: string;
  description: string;
  status: string;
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

const NAMESPACE_COLUMNS = sql`id, public_id, org_id, name, description, status, created_at`;

export class PostgresTenancyRepository implements TenancyRepository {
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
          sysRole: row.sys_role as SysRole,
          orgPublicId: row.org_public_id,
          userPublicId: row.user_public_id,
        };
  }

  async getOrganization(orgId: Id): Promise<Organization | undefined> {
    const result = await sql<OrganizationRow>`
      select id, public_id, name, status from organizations where id = ${orgId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toOrganization(row);
  }

  async getUser(userId: Id): Promise<User | undefined> {
    const result = await sql<UserRow>`
      select id, public_id, org_id, email, phone, display_name, avatar_url, bio,
             password_hash, password_changed, last_login_at, status
      from users where id = ${userId} and status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async listNamespaces(orgId: Id): Promise<Namespace[]> {
    const result = await sql<NamespaceRow>`
      select ${NAMESPACE_COLUMNS}
      from namespaces
      where org_id = ${orgId} and status <> 'archived'
      order by name, id
    `.execute(this.db);
    return result.rows.map(toNamespace);
  }

  async findNamespaceByPublicId(orgId: Id, publicId: string): Promise<Namespace | undefined> {
    const result = await sql<NamespaceRow>`
      select ${NAMESPACE_COLUMNS}
      from namespaces
      where org_id = ${orgId} and public_id = ${publicId} and status <> 'archived'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toNamespace(row);
  }

  async findNamespacesByPublicIds(orgId: Id, publicIds: string[]): Promise<Namespace[]> {
    if (publicIds.length === 0) {
      return [];
    }
    const result = await sql<NamespaceRow>`
      select ${NAMESPACE_COLUMNS}
      from namespaces
      where org_id = ${orgId} and public_id = any(${publicIds}) and status <> 'archived'
    `.execute(this.db);
    return result.rows.map(toNamespace);
  }

  async findNamespacesByIds(orgId: Id, ids: Id[]): Promise<Namespace[]> {
    if (ids.length === 0) {
      return [];
    }
    const result = await sql<NamespaceRow>`
      select ${NAMESPACE_COLUMNS}
      from namespaces
      where org_id = ${orgId} and id = any(${ids})
    `.execute(this.db);
    return result.rows.map(toNamespace);
  }

  async findUserIdsByEmployeePublicIds(
    orgId: Id,
    publicIds: string[],
  ): Promise<Map<string, Id>> {
    if (publicIds.length === 0) {
      return new Map();
    }
    const result = await sql<{ public_id: string; user_id: string }>`
      select public_id, user_id from employees
      where org_id = ${orgId} and public_id = any(${publicIds}) and status = 'active'
    `.execute(this.db);
    return new Map(result.rows.map((row) => [row.public_id, Number(row.user_id)]));
  }

  async findEmployeePublicIdsByUserIds(
    orgId: Id,
    userIds: Id[],
  ): Promise<Map<Id, string>> {
    if (userIds.length === 0) {
      return new Map();
    }
    const result = await sql<{ public_id: string; user_id: string }>`
      select public_id, user_id from employees
      where org_id = ${orgId} and user_id = any(${userIds}) and status = 'active'
    `.execute(this.db);
    return new Map(result.rows.map((row) => [Number(row.user_id), row.public_id]));
  }

  async createNamespace(input: {
    orgId: Id;
    name: string;
    description?: string;
    createdBy?: Id;
  }): Promise<Namespace> {
    return withPublicIdRetry(async (publicId) => {
      // Dual-write the legacy knowledge_spaces row until the contract migration.
      // A hidden compat workspace satisfies its old NOT NULL workspace_id FK.
      const result = await sql<NamespaceRow>`
        with compat_ws as (
          insert into knowledge_workspaces (public_id, org_id, name)
          values (
            substr(md5(${`namespace-compat:${input.orgId}`}), 1, 16),
            ${input.orgId},
            '__namespace_compat__'
          )
          on conflict (org_id, name)
          do update set updated_at = knowledge_workspaces.updated_at
          returning id
        ), inserted as (
          insert into namespaces (public_id, org_id, name, description, created_by)
          values (
            ${publicId}, ${input.orgId}, ${input.name}, ${input.description ?? ""},
            ${input.createdBy ?? 0}
          )
          on conflict (public_id) do nothing
          returning id, public_id, org_id, name, description, status, created_at
        ), legacy as (
          insert into knowledge_spaces (
            id, public_id, org_id, workspace_id, name, type, description,
            data_source_type, data_source_subtype
          )
          select inserted.id, inserted.public_id, inserted.org_id, compat_ws.id,
                 inserted.name, 'team', inserted.description, 'standard', 'standard'
          from inserted cross join compat_ws
          returning id
        )
        select id, public_id, org_id, name, description, status, created_at from inserted
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toNamespace(row);
    });
  }

  async updateNamespace(
    orgId: Id,
    publicId: string,
    patch: { name?: string; description?: string },
  ): Promise<Namespace | undefined> {
    const result = await sql<NamespaceRow>`
      with updated as (
        update namespaces
        set name = coalesce(${patch.name ?? null}, name),
            description = coalesce(${patch.description ?? null}, description),
            updated_at = now()
        where org_id = ${orgId} and public_id = ${publicId} and status <> 'archived'
        returning id, public_id, org_id, name, description, status, created_at
      ), legacy as (
        update knowledge_spaces s
        set name = updated.name,
            description = updated.description,
            updated_at = now()
        from updated
        where s.id = updated.id
        returning s.id
      )
      select id, public_id, org_id, name, description, status, created_at from updated
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toNamespace(row);
  }

  async archiveNamespace(orgId: Id, publicId: string): Promise<boolean> {
    const result = await sql<{ id: string }>`
      with archived as (
        update namespaces
        set status = 'archived', updated_at = now()
        where org_id = ${orgId} and public_id = ${publicId} and status <> 'archived'
        returning id
      ), legacy as (
        update knowledge_spaces s
        set status = 'archived', updated_at = now()
        from archived a
        where s.id = a.id
        returning s.id
      )
      select id from archived
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async archiveNamespaceById(orgId: Id, namespaceId: Id): Promise<boolean> {
    const result = await sql<{ id: string }>`
      with archived as (
        update namespaces
        set status = 'archived', updated_at = now()
        where org_id = ${orgId} and id = ${namespaceId} and status <> 'archived'
        returning id
      ), legacy as (
        update knowledge_spaces s
        set status = 'archived', updated_at = now()
        from archived a
        where s.id = a.id
        returning s.id
      )
      select id from archived
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async hasOrganizations(): Promise<boolean> {
    const result = await sql<{ present: boolean }>`
      select exists(select 1 from organizations) as present
    `.execute(this.db);
    return result.rows[0]?.present === true;
  }

  async createOrganization(name: string): Promise<Organization> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<OrganizationRow>`
        insert into organizations (public_id, name) values (${publicId}, ${name})
        on conflict (public_id) do nothing
        returning id, public_id, name, status
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toOrganization(row);
    });
  }

  async renameOrganization(orgId: Id, name: string): Promise<Organization | undefined> {
    const result = await sql<OrganizationRow>`
      update organizations set name = ${name}, updated_at = now()
      where id = ${orgId}
      returning id, public_id, name, status
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toOrganization(row);
  }

  async createUser(orgId: Id, email: string): Promise<User> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<UserRow>`
        insert into users (public_id, org_id, email) values (${publicId}, ${orgId}, ${email})
        on conflict (public_id) do nothing
        returning id, public_id, org_id, email, phone, display_name, avatar_url, bio,
                  password_hash, password_changed, last_login_at, status
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toUser(row);
    });
  }

  async createApiKey(input: {
    orgId: Id;
    userId: Id;
    name: string;
    plaintext: string;
  }): Promise<void> {
    await withPublicIdRetry(async (publicId) => {
      const result = await sql<{ id: string }>`
        insert into api_keys (public_id, org_id, name, key_prefix, key_hash, created_by)
        values (
          ${publicId},
          ${input.orgId},
          ${input.name},
          ${apiKeyPrefix(input.plaintext)},
          ${hashApiKey(input.plaintext)},
          ${input.userId}
        )
        on conflict (public_id) do nothing
        returning id
      `.execute(this.db);
      return result.rows[0] === undefined ? undefined : true;
    });
  }
}

function toOrganization(row: OrganizationRow): Organization {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    name: row.name,
    status: row.status,
  };
}

function toUser(row: UserRow): User {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: row.org_id === null ? null : Number(row.org_id),
    email: row.email,
    phone: row.phone,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    bio: row.bio,
    passwordHash: row.password_hash,
    passwordChanged: row.password_changed,
    lastLoginAt: row.last_login_at,
    status: row.status,
  };
}

function toNamespace(row: NamespaceRow): Namespace {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    name: row.name,
    description: row.description,
    status: row.status,
    createdAt: row.created_at,
  };
}
