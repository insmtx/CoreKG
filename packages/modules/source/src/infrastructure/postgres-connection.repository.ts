import { sql } from "kysely";
import { AppError, type Db } from "@corekg/framework";
import {
  toTableRows,
  type DatabaseConnection,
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
      typeof row.primary_key !== "string" ||
      !Array.isArray(row.columns)
    ) {
      continue;
    }
    const columns = row.columns.filter((column): column is string => typeof column === "string");
    const where = typeof row.where === "string" ? row.where : undefined;
    tables.push({
      name: row.name,
      primaryKey: row.primary_key,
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
      createdBy: number;
    },
  ): Promise<DatabaseConnection> {
    try {
      const result = await sql<ConnectionRow>`
        insert into database_connections (
          public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name,
          allowed_tables, created_by
        ) values (
          ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.name},
          ${input.driver}, ${input.dsnRef}, ${input.schemaName},
          ${JSON.stringify(toTableRows(input.allowedTables))}::jsonb, ${input.createdBy}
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
      dsnRef?: string;
      schemaName?: string;
      allowedTables?: DatabaseTableSpec[];
      status?: DatabaseConnectionStatus;
    },
  ): Promise<DatabaseConnection | undefined> {
    try {
      const result = await sql<ConnectionRow>`
        update database_connections set
          name = case when ${patch.name !== undefined} then ${patch.name ?? ""} else name end,
          dsn_ref = case when ${patch.dsnRef !== undefined} then ${patch.dsnRef ?? ""} else dsn_ref end,
          schema_name = case when ${patch.schemaName !== undefined}
            then ${patch.schemaName ?? ""} else schema_name end,
          allowed_tables = case when ${patch.allowedTables !== undefined}
            then ${JSON.stringify(toTableRows(patch.allowedTables ?? []))}::jsonb
            else allowed_tables end,
          status = case when ${patch.status !== undefined}
            then ${patch.status ?? "active"} else status end,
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

  async softDelete(orgId: number, namespaceId: number, id: number): Promise<void> {
    await sql`
      update database_connections
      set status = 'deleted', updated_at = now()
      where id = ${id} and org_id = ${orgId} and namespace_id = ${namespaceId}
    `.execute(this.db);
  }
}

function uniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as { code?: string; constraint?: string };
  return candidate.code === "23505" && candidate.constraint === constraint;
}
