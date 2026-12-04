import { sql } from "kysely";
import { AppError, withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { CreateUserInput, IdentityRepository } from "../application/ports/identity-repository.js";
import type { ExternalIdentity, User, UserIdentification } from "../domain/identity.js";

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

interface UinRow {
  id: string;
  public_id: string;
  user_id: string;
  org_id: string | null;
  subject_type: string;
  issuer: string;
  name: string;
  status: string;
  last_login_at: Date | null;
}

interface ExternalRow {
  id: string;
  provider: string;
  external_id: string;
  union_id: string | null;
  user_id: string;
}

const USER_COLUMNS = sql`
  id, public_id, org_id, email, phone, display_name, avatar_url, bio,
  password_hash, password_changed, last_login_at, status
`;

export class PostgresIdentityRepository implements IdentityRepository {
  constructor(private readonly db: Db) {}

  async findUserByEmail(email: string): Promise<User | undefined> {
    const result = await sql<UserRow>`
      select ${USER_COLUMNS} from users
      where lower(email) = lower(${email}) and status = 'active'
    `.execute(this.db);
    return toUser(result.rows[0]);
  }

  async findUserByPublicId(publicId: string): Promise<User | undefined> {
    const result = await sql<UserRow>`
      select ${USER_COLUMNS} from users
      where public_id = ${publicId} and status = 'active'
    `.execute(this.db);
    return toUser(result.rows[0]);
  }

  async findUserByPhone(phone: string): Promise<User | undefined> {
    const result = await sql<UserRow>`
      select ${USER_COLUMNS} from users
      where phone = ${phone} and status = 'active'
    `.execute(this.db);
    return toUser(result.rows[0]);
  }

  async findUserById(id: Id): Promise<User | undefined> {
    const result = await sql<UserRow>`
      select ${USER_COLUMNS} from users where id = ${id}
    `.execute(this.db);
    return toUser(result.rows[0]);
  }

  async createUser(input: CreateUserInput): Promise<User> {
    try {
      return await withPublicIdRetry(async (publicId) => {
      const result = await sql<UserRow>`
        insert into users (public_id, email, phone, display_name, password_hash)
        values (
          ${publicId},
          ${input.email ?? null},
          ${input.phone ?? null},
          ${input.displayName ?? null},
          ${input.passwordHash ?? null}
        )
        on conflict (public_id) do nothing
        returning ${USER_COLUMNS}
      `.execute(this.db);
        return toUser(result.rows[0]);
      });
    } catch (error) {
      throw mapUniqueViolation(error);
    }
  }

  async updateUserPassword(id: Id, passwordHash: string): Promise<void> {
    await sql`
      update users set password_hash = ${passwordHash}, password_changed = true
      where id = ${id}
    `.execute(this.db);
  }

  async updateUserLastLogin(id: Id): Promise<void> {
    await sql`update users set last_login_at = now() where id = ${id}`.execute(this.db);
  }

  async updateUserStatus(id: Id, status: string): Promise<void> {
    await sql`update users set status = ${status} where id = ${id}`.execute(this.db);
  }

  async updateUserProfile(
    id: Id,
    input: Partial<Pick<User, "displayName" | "avatarUrl" | "bio" | "phone">>,
  ): Promise<User> {
    let result;
    try {
      result = await sql<UserRow>`
        update users set
          display_name = case when ${input.displayName === undefined} then display_name else ${input.displayName ?? null} end,
          avatar_url = case when ${input.avatarUrl === undefined} then avatar_url else ${input.avatarUrl ?? null} end,
          bio = case when ${input.bio === undefined} then bio else ${input.bio ?? null} end,
          phone = case when ${input.phone === undefined} then phone else ${input.phone ?? null} end
        where id = ${id}
        returning ${USER_COLUMNS}
      `.execute(this.db);
    } catch (error) {
      throw mapUniqueViolation(error);
    }
    const user = toUser(result.rows[0]);
    if (user === undefined) {
      throw new Error("user not found");
    }
    return user;
  }

  async findUinById(id: Id): Promise<UserIdentification | undefined> {
    const result = await sql<UinRow>`
      select id, public_id, user_id, org_id, subject_type, issuer, name, status, last_login_at
      from user_identifications where id = ${id}
    `.execute(this.db);
    return toUin(result.rows[0]);
  }

  async findUinByPublicId(publicId: string): Promise<UserIdentification | undefined> {
    const result = await sql<UinRow>`
      select id, public_id, user_id, org_id, subject_type, issuer, name, status, last_login_at
      from user_identifications where public_id = ${publicId}
    `.execute(this.db);
    return toUin(result.rows[0]);
  }

  async listUins(userId: Id, issuer?: string): Promise<UserIdentification[]> {
    const result =
      issuer === undefined
        ? await sql<UinRow>`
            select id, public_id, user_id, org_id, subject_type, issuer, name, status, last_login_at
            from user_identifications
            where user_id = ${userId} and status = 'normal'
            order by id
          `.execute(this.db)
        : await sql<UinRow>`
            select id, public_id, user_id, org_id, subject_type, issuer, name, status, last_login_at
            from user_identifications
            where user_id = ${userId} and issuer = ${issuer} and status = 'normal'
            order by id
          `.execute(this.db);
    return result.rows.map(toUin).filter((row): row is UserIdentification => row !== undefined);
  }

  async createUin(input: {
    userId: Id;
    orgId: Id | null;
    subjectType: "company" | "individual";
    issuer: string;
    name: string;
  }): Promise<UserIdentification> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<UinRow>`
        insert into user_identifications (public_id, user_id, org_id, subject_type, issuer, name)
        values (
          ${publicId},
          ${input.userId},
          ${input.orgId},
          ${input.subjectType},
          ${input.issuer},
          ${input.name}
        )
        on conflict (public_id) do nothing
        returning id, public_id, user_id, org_id, subject_type, issuer, name, status, last_login_at
      `.execute(this.db);
      return toUin(result.rows[0]);
    });
  }

  async findExternalIdentity(
    provider: string,
    externalId: string,
  ): Promise<ExternalIdentity | undefined> {
    const result = await sql<ExternalRow>`
      select id, provider, external_id, union_id, user_id
      from external_identities
      where provider = ${provider} and external_id = ${externalId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : {
          id: Number(row.id),
          provider: row.provider,
          externalId: row.external_id,
          unionId: row.union_id,
          userId: Number(row.user_id),
        };
  }

  async createExternalIdentity(input: {
    provider: string;
    externalId: string;
    unionId?: string;
    userId: Id;
  }): Promise<void> {
    await sql`
      insert into external_identities (provider, external_id, union_id, user_id)
      values (${input.provider}, ${input.externalId}, ${input.unionId ?? null}, ${input.userId})
      on conflict (provider, external_id) do nothing
    `.execute(this.db);
  }
}

/** Maps identity unique violations to stable API errors; other errors pass through. */
function mapUniqueViolation(error: unknown): unknown {
  if (typeof error !== "object" || error === null) {
    return error;
  }
  const { code, constraint } = error as { code?: string; constraint?: string };
  if (code !== "23505") {
    return error;
  }
  if (constraint?.includes("email") === true) {
    return new AppError("conflict", 409, "email_exists");
  }
  if (constraint?.includes("phone") === true) {
    return new AppError("conflict", 409, "phone_exists");
  }
  return error;
}

function toUser(row: UserRow | undefined): User | undefined {
  if (row === undefined) {
    return undefined;
  }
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

function toUin(row: UinRow | undefined): UserIdentification | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    publicId: row.public_id,
    userId: Number(row.user_id),
    orgId: row.org_id === null ? null : Number(row.org_id),
    subjectType: row.subject_type === "individual" ? "individual" : "company",
    issuer: row.issuer,
    name: row.name,
    status: row.status,
    lastLoginAt: row.last_login_at,
  };
}
