import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { TenancyRepository } from "../application/ports.js";
import {
  apiKeyPrefix,
  hashApiKey,
  type Organization,
  type Principal,
  type Space,
  type SpaceType,
  type SysRole,
  type User,
  type Workspace,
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

interface WorkspaceRow {
  id: string;
  public_id: string;
  org_id: string;
  name: string;
  status: string;
}

interface SpaceRow {
  id: string;
  public_id: string;
  org_id: string;
  workspace_id: string;
  name: string;
  description: string;
  data_source_type: string;
  data_source_subtype: string;
  type: string;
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

  async listWorkspaces(orgId: Id): Promise<Workspace[]> {
    const result = await sql<WorkspaceRow>`
      select id, public_id, org_id, name, status
      from knowledge_workspaces
      where org_id = ${orgId} and status = 'active'
      order by name
    `.execute(this.db);
    return result.rows.map(toWorkspace);
  }

  async findWorkspaceByPublicId(orgId: Id, publicId: string): Promise<Workspace | undefined> {
    const result = await sql<WorkspaceRow>`
      select id, public_id, org_id, name, status
      from knowledge_workspaces
      where org_id = ${orgId} and public_id = ${publicId} and status = 'active'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toWorkspace(row);
  }

  async createWorkspace(orgId: Id, name: string): Promise<Workspace> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<WorkspaceRow>`
        insert into knowledge_workspaces (public_id, org_id, name)
        values (${publicId}, ${orgId}, ${name})
        on conflict (public_id) do nothing
        returning id, public_id, org_id, name, status
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toWorkspace(row);
    });
  }

  async listSpaces(orgId: Id, workspaceId?: Id): Promise<Space[]> {
    const query =
      workspaceId === undefined
        ? sql<SpaceRow>`
            select id, public_id, org_id, workspace_id, name, description, data_source_type, data_source_subtype, type, status, created_at
            from knowledge_spaces
            where org_id = ${orgId} and status <> 'archived'
            order by name
          `
        : sql<SpaceRow>`
            select id, public_id, org_id, workspace_id, name, description, data_source_type, data_source_subtype, type, status, created_at
            from knowledge_spaces
            where org_id = ${orgId} and workspace_id = ${workspaceId} and status <> 'archived'
            order by name
          `;
    const result = await query.execute(this.db);
    return result.rows.map(toSpace);
  }

  async findSpaceByPublicId(orgId: Id, publicId: string): Promise<Space | undefined> {
    const result = await sql<SpaceRow>`
      select id, public_id, org_id, workspace_id, name, description, data_source_type,
             data_source_subtype, type, status, created_at
      from knowledge_spaces
      where org_id = ${orgId} and public_id = ${publicId} and status <> 'archived'
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toSpace(row);
  }

  async findSpacesByPublicIds(orgId: Id, publicIds: string[]): Promise<Space[]> {
    if (publicIds.length === 0) {
      return [];
    }
    const result = await sql<SpaceRow>`
      select id, public_id, org_id, workspace_id, name, description, data_source_type, data_source_subtype, type, status, created_at
      from knowledge_spaces
      where org_id = ${orgId} and public_id = any(${publicIds}) and status <> 'archived'
    `.execute(this.db);
    return result.rows.map(toSpace);
  }

  async findSpacesByIds(orgId: Id, ids: Id[]): Promise<Space[]> {
    if (ids.length === 0) {
      return [];
    }
    const result = await sql<SpaceRow>`
      select id, public_id, org_id, workspace_id, name, description, data_source_type, data_source_subtype, type, status, created_at
      from knowledge_spaces
      where org_id = ${orgId} and id = any(${ids})
    `.execute(this.db);
    return result.rows.map(toSpace);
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

  async createSpace(input: {
    orgId: Id;
    workspaceId: Id;
    name: string;
    type: SpaceType;
    description?: string;
    dataSourceType?: string;
    dataSourceSubtype?: string;
  }): Promise<Space> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<SpaceRow>`
        insert into knowledge_spaces (
          public_id, org_id, workspace_id, name, type, description,
          data_source_type, data_source_subtype
        )
        values (
          ${publicId}, ${input.orgId}, ${input.workspaceId}, ${input.name}, ${input.type},
          ${input.description ?? ""}, ${input.dataSourceType ?? "standard"},
          ${input.dataSourceSubtype ?? "standard"}
        )
        on conflict (public_id) do nothing
        returning id, public_id, org_id, workspace_id, name, description,
                  data_source_type, data_source_subtype, type, status, created_at
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toSpace(row);
    });
  }

  async updateSpace(
    orgId: Id,
    publicId: string,
    patch: { name?: string; description?: string },
  ): Promise<Space | undefined> {
    const result = await sql<SpaceRow>`
      update knowledge_spaces
      set name = coalesce(${patch.name ?? null}, name),
          description = coalesce(${patch.description ?? null}, description),
          updated_at = now()
      where org_id = ${orgId} and public_id = ${publicId} and status <> 'archived'
      returning id, public_id, org_id, workspace_id, name, description,
                data_source_type, data_source_subtype, type, status, created_at
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toSpace(row);
  }

  async archiveSpace(orgId: Id, publicId: string): Promise<boolean> {
    const result = await sql`
      update knowledge_spaces
      set status = 'archived', updated_at = now()
      where org_id = ${orgId} and public_id = ${publicId} and status <> 'archived'
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async archiveSpaceById(orgId: Id, spaceId: Id): Promise<boolean> {
    const result = await sql`
      update knowledge_spaces
      set status = 'archived', updated_at = now()
      where org_id = ${orgId} and id = ${spaceId} and status <> 'archived'
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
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

function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    name: row.name,
    status: row.status,
  };
}

function toSpace(row: SpaceRow): Space {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    workspaceId: Number(row.workspace_id),
    name: row.name,
    description: row.description,
    dataSourceType: row.data_source_type,
    dataSourceSubtype: row.data_source_subtype,
    type: row.type as SpaceType,
    status: row.status,
    createdAt: row.created_at,
  };
}
