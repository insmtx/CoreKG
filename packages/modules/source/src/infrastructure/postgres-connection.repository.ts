import { sql } from "kysely";
import { AppError, type Db } from "@corekg/framework";
import {
  toTableRows,
  type DatabaseConnection,
  type DatabaseConnectionAuthorization,
  type DatabaseConnectionAuthorizationStatus,
  type DatabaseConnectionStatus,
  type DatabaseDriver,
  type DatabaseTableSpec,
} from "../domain/connection.js";
import type { DatabaseConnectionRepository } from "../application/connection-ports.js";
import type { Trx } from "../application/ports.js";

interface ConnectionRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  name: string;
  driver: DatabaseDriver;
  dsn_ref: string;
  schema_name: string;
  allowed_tables: unknown;
  status: DatabaseConnectionStatus;
  last_test_ok: boolean | null;
  last_tested_at: Date | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

/** Reads stay permissive: unknown or broken entries are ignored. */
function tablesOf(value: unknown): DatabaseTableSpec[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const tables: DatabaseTableSpec[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const row = entry as Record<string, unknown>;
    if (
      typeof row.name !== "string" ||
      !Array.isArray(row.columns) ||
      (row.primary_key !== undefined && typeof row.primary_key !== "string") ||
      (row.key_columns !== undefined &&
        (!Array.isArray(row.key_columns) ||
          !row.key_columns.every((column) => typeof column === "string")))
    ) {
      continue;
    }
    const columns = row.columns.filter((column): column is string => typeof column === "string");
    const where = typeof row.where === "string" ? row.where : undefined;
    const keyColumns = Array.isArray(row.key_columns)
      ? (row.key_columns as string[])
      : undefined;
    tables.push({
      name: row.name,
      ...(typeof row.primary_key === "string" ? { primaryKey: row.primary_key } : {}),
      ...(keyColumns === undefined || keyColumns.length === 0 ? {} : { keyColumns }),
      columns,
      ...(where === undefined ? {} : { where }),
    });
  }
  return tables;
}

const connectionOf = (row: ConnectionRow): DatabaseConnection => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  name: row.name,
  driver: row.driver,
  dsnRef: row.dsn_ref,
  schemaName: row.schema_name,
  allowedTables: tablesOf(row.allowed_tables),
  status: row.status,
  lastTestOk: row.last_test_ok ?? null,
  lastTestedAt: row.last_tested_at ?? null,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

interface AuthorizationRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  connection_id: string;
  status: DatabaseConnectionAuthorizationStatus;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const authorizationOf = (row: AuthorizationRow): DatabaseConnectionAuthorization => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  connectionId: Number(row.connection_id),
  status: row.status,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const CONFLICT = (): AppError =>
  new AppError("database_connection_name_conflict", 409, "database_connection_name_conflict");

export class PostgresDatabaseConnectionRepository implements DatabaseConnectionRepository {
  constructor(private readonly db: Db) {}

  async list(namespaceId: number): Promise<DatabaseConnection[]> {
    const result = await sql<ConnectionRow>`
      select * from database_connections
      where namespace_id = ${namespaceId} and status <> 'deleted'
      order by id desc
    `.execute(this.db);
    return result.rows.map(connectionOf);
  }

  async findById(
    orgId: number,
    namespaceId: number,
    id: number,
  ): Promise<DatabaseConnection | undefined> {
    const result = await sql<ConnectionRow>`
      select * from database_connections
      where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
        and status <> 'deleted'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : connectionOf(result.rows[0]);
  }

  async findByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection | undefined> {
    const result = await sql<ConnectionRow>`
      select * from database_connections
      where public_id = ${publicId} and org_id = ${orgId} and namespace_id = ${namespaceId}
        and status <> 'deleted'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : connectionOf(result.rows[0]);
  }

  async insert(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      name: string;
      driver: DatabaseDriver;
      dsnRef: string;
      schemaName: string;
      allowedTables: DatabaseTableSpec[];
      lastTestOk?: boolean | null;
      lastTestedAt?: Date | null;
      createdBy: number;
    },
  ): Promise<DatabaseConnection> {
    try {
      const result = await sql<ConnectionRow>`
        insert into database_connections (
          public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name,
          allowed_tables, last_test_ok, last_tested_at, created_by
        ) values (
          ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.name},
          ${input.driver}, ${input.dsnRef}, ${input.schemaName},
          ${JSON.stringify(toTableRows(input.allowedTables))}::jsonb,
          ${input.lastTestOk ?? null}, ${input.lastTestedAt ?? null}, ${input.createdBy}
        )
        returning *
      `.execute(trx);
      return connectionOf(result.rows[0]!);
    } catch (error) {
      if (uniqueViolation(error, "uk_database_connections_namespace_name")) {
        throw CONFLICT();
      }
      throw error;
    }
  }

  async update(
    orgId: number,
    namespaceId: number,
    id: number,
    patch: {
      name?: string;
      driver?: DatabaseDriver;
      dsnRef?: string;
      schemaName?: string;
      allowedTables?: DatabaseTableSpec[];
      status?: DatabaseConnectionStatus;
      lastTestOk?: boolean;
      lastTestedAt?: Date;
    },
  ): Promise<DatabaseConnection | undefined> {
    try {
      const result = await sql<ConnectionRow>`
        update database_connections set
          name = case when ${patch.name !== undefined} then ${patch.name ?? ""} else name end,
          driver = case when ${patch.driver !== undefined}
            then ${patch.driver ?? "postgres"} else driver end,
          dsn_ref = case when ${patch.dsnRef !== undefined} then ${patch.dsnRef ?? ""} else dsn_ref end,
          schema_name = case when ${patch.schemaName !== undefined}
            then ${patch.schemaName ?? ""} else schema_name end,
          allowed_tables = case when ${patch.allowedTables !== undefined}
            then ${JSON.stringify(toTableRows(patch.allowedTables ?? []))}::jsonb
            else allowed_tables end,
          status = case when ${patch.status !== undefined}
            then ${patch.status ?? "active"} else status end,
          last_test_ok = case when ${patch.lastTestOk !== undefined}
            then ${patch.lastTestOk ?? false} else last_test_ok end,
          last_tested_at = case when ${patch.lastTestedAt !== undefined}
            then ${patch.lastTestedAt ?? new Date(0)} else last_tested_at end,
          updated_at = now()
        where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
          and status <> 'deleted'
        returning *
      `.execute(this.db);
      return result.rows[0] === undefined ? undefined : connectionOf(result.rows[0]);
    } catch (error) {
      if (uniqueViolation(error, "uk_database_connections_namespace_name")) {
        throw CONFLICT();
      }
      throw error;
    }
  }

  async replaceIdentity(
    trx: Trx,
    oldId: number,
    input: {
      publicId: string;
      name: string;
      driver: DatabaseDriver;
      dsnRef: string;
      schemaName: string;
      allowedTables: DatabaseTableSpec[];
      createdBy: number;
    },
  ): Promise<DatabaseConnection> {
    const old = await sql<{ org_id: string; namespace_id: string }>`
      update database_connections
      set status = 'deleted', updated_at = now()
      where id = ${oldId} and status <> 'deleted'
      returning org_id, namespace_id
    `.execute(trx);
    if (old.rows[0] === undefined) {
      throw new AppError("database_connection_not_found", 404, "database_connection_not_found");
    }
    const created = await this.insert(trx, {
      publicId: input.publicId,
      orgId: Number(old.rows[0].org_id),
      namespaceId: Number(old.rows[0].namespace_id),
      name: input.name,
      driver: input.driver,
      dsnRef: input.dsnRef,
      schemaName: input.schemaName,
      allowedTables: input.allowedTables,
      lastTestOk: true,
      lastTestedAt: new Date(),
      createdBy: input.createdBy,
    });
    await sql`
      update database_connection_authorizations
      set connection_id = ${created.id}, updated_at = now()
      where connection_id = ${oldId}
    `.execute(trx);
    return created;
  }

  async softDelete(
    orgId: number,
    namespaceId: number,
    id: number,
    trx?: Trx,
  ): Promise<void> {
    const db = trx ?? this.db;
    await sql`
      update database_connections
      set status = 'deleted', updated_at = now()
      where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
    `.execute(db);
    await sql`
      update database_connection_authorizations
      set status = 'revoked', updated_at = now()
      where connection_id = ${id} and org_id = ${orgId} and status <> 'revoked'
    `.execute(db);
  }

  async insertAuthorization(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      connectionId: number;
      createdBy: number;
    },
  ): Promise<DatabaseConnectionAuthorization> {
    const result = await sql<AuthorizationRow>`
      insert into database_connection_authorizations (
        public_id, org_id, namespace_id, connection_id, status, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.connectionId},
        'active', ${input.createdBy}
      )
      returning *
    `.execute(trx);
    return authorizationOf(result.rows[0]!);
  }

  async findAuthorization(
    orgId: number,
    namespaceId: number,
    connectionId: number,
    trx?: Trx,
  ): Promise<DatabaseConnectionAuthorization | undefined> {
    const result = await sql<AuthorizationRow>`
      select * from database_connection_authorizations
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and connection_id = ${connectionId}
    `.execute(trx ?? this.db);
    return result.rows[0] === undefined ? undefined : authorizationOf(result.rows[0]);
  }

  async listAuthorizations(
    orgId: number,
    connectionId: number,
  ): Promise<DatabaseConnectionAuthorization[]> {
    const result = await sql<AuthorizationRow>`
      select * from database_connection_authorizations
      where org_id = ${orgId} and connection_id = ${connectionId}
      order by id
    `.execute(this.db);
    return result.rows.map(authorizationOf);
  }

  async setAuthorizationStatus(
    orgId: number,
    connectionId: number,
    namespaceId: number,
    status: DatabaseConnectionAuthorizationStatus,
    trx?: Trx,
  ): Promise<DatabaseConnectionAuthorization | undefined> {
    const result = await sql<AuthorizationRow>`
      update database_connection_authorizations
      set status = ${status}, updated_at = now()
      where org_id = ${orgId} and connection_id = ${connectionId}
        and namespace_id = ${namespaceId}
      returning *
    `.execute(trx ?? this.db);
    return result.rows[0] === undefined ? undefined : authorizationOf(result.rows[0]);
  }

  async findAuthorizedById(
    orgId: number,
    namespaceId: number,
    id: number,
  ): Promise<DatabaseConnection | undefined> {
    const result = await sql<ConnectionRow>`
      select c.* from database_connections c
      join database_connection_authorizations a on a.connection_id = c.id
      where c.id = ${id} and c.org_id = ${orgId} and c.status <> 'deleted'
        and a.org_id = ${orgId} and a.namespace_id = ${namespaceId}
        and a.status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : connectionOf(result.rows[0]);
  }

  async findAuthorizedByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection | undefined> {
    const result = await sql<ConnectionRow>`
      select c.* from database_connections c
      join database_connection_authorizations a on a.connection_id = c.id
      where c.public_id = ${publicId} and c.org_id = ${orgId} and c.status <> 'deleted'
        and a.org_id = ${orgId} and a.namespace_id = ${namespaceId}
        and a.status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : connectionOf(result.rows[0]);
  }

  async listAuthorized(orgId: number, namespaceId: number): Promise<DatabaseConnection[]> {
    const result = await sql<ConnectionRow>`
      select distinct c.* from database_connections c
      join database_connection_authorizations a on a.connection_id = c.id
      where c.org_id = ${orgId} and c.status = 'active'
        and a.org_id = ${orgId} and a.namespace_id = ${namespaceId}
        and a.status = 'active'
      order by c.id desc
    `.execute(this.db);
    return result.rows.map(connectionOf);
  }
}

function uniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as { code?: string; constraint?: string };
  return candidate.code === "23505" && candidate.constraint === constraint;
}
