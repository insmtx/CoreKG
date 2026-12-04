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
  org_id: string;
  email: string;
  display_name: string | null;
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
  type: string;
  status: string;
}

interface PrincipalRow {
  api_key_id: string;
  org_id: string;
  user_id: string;
}

export class PostgresTenancyRepository implements TenancyRepository {
  constructor(private readonly db: Db) {}

  async findPrincipalByKeyHash(keyHash: string): Promise<Principal | undefined> {
    const result = await sql<PrincipalRow>`
      select id as api_key_id, org_id, created_by as user_id
      from api_keys
      where key_hash = ${keyHash}
        and status = 'active'
        and created_by is not null
        and (expires_at is null or expires_at > now())
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : {
          apiKeyId: Number(row.api_key_id),
          orgId: Number(row.org_id),
          userId: Number(row.user_id),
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
      select id, public_id, org_id, email, display_name, status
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
            select id, public_id, org_id, workspace_id, name, type, status
            from knowledge_spaces
            where org_id = ${orgId} and status <> 'archived'
            order by name
          `
        : sql<SpaceRow>`
            select id, public_id, org_id, workspace_id, name, type, status
            from knowledge_spaces
            where org_id = ${orgId} and workspace_id = ${workspaceId} and status <> 'archived'
            order by name
          `;
    const result = await query.execute(this.db);
    return result.rows.map(toSpace);
  }

  async createSpace(input: {
    orgId: Id;
    workspaceId: Id;
    name: string;
    type: SpaceType;
  }): Promise<Space> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<SpaceRow>`
        insert into knowledge_spaces (public_id, org_id, workspace_id, name, type)
        values (${publicId}, ${input.orgId}, ${input.workspaceId}, ${input.name}, ${input.type})
        on conflict (public_id) do nothing
        returning id, public_id, org_id, workspace_id, name, type, status
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toSpace(row);
    });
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

  async createUser(orgId: Id, email: string): Promise<User> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<UserRow>`
        insert into users (public_id, org_id, email) values (${publicId}, ${orgId}, ${email})
        on conflict (public_id) do nothing
        returning id, public_id, org_id, email, display_name, status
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
    orgId: Number(row.org_id),
    email: row.email,
    displayName: row.display_name,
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
    type: row.type as SpaceType,
    status: row.status,
  };
}
