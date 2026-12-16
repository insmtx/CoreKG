import { createHash } from "node:crypto";
import {
  AppError,
  PostgresOutboxWriter,
  createId,
  withTransaction,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import {
  DATABASE_DRIVERS,
  toTableRows,
  type DatabaseConnection,
  type DatabaseDriver,
  type DatabaseTableSpec,
} from "../domain/connection.js";
import { configSecretError, isAllowedSourceRef } from "../domain/source.js";
import type {
  DatabaseConnectionRepository,
  DatabaseConnectionResolver,
  ResolvedDatabaseConnection,
} from "./connection-ports.js";
import type { DatabaseConnector } from "./connection-ports.js";

const NOT_FOUND = (): AppError =>
  new AppError("database_connection_not_found", 404, "database_connection_not_found");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ConnectionValues {
  name: string;
  driver: DatabaseDriver;
  dsnRef: string;
  schemaName: string;
  allowedTables: DatabaseTableSpec[];
}

export class DatabaseConnectionService implements DatabaseConnectionResolver {
  constructor(
    private readonly deps: {
      db: Db;
      repository: DatabaseConnectionRepository;
      connector: DatabaseConnector;
      outbox?: OutboxWriter;
    },
  ) {}

  async list(_orgId: number, namespaceId: number): Promise<DatabaseConnection[]> {
    return this.deps.repository.list(namespaceId);
  }

  async getByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection> {
    const connection = await this.deps.repository.findByPublicId(orgId, namespaceId, publicId);
    if (connection === undefined) {
      throw NOT_FOUND();
    }
    return connection;
  }

  async create(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    values: ConnectionValues;
  }): Promise<DatabaseConnection> {
    const values = this.validated(input.values);
    return withTransaction(this.deps.db, (trx) =>
      this.deps.repository.insert(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name: values.name,
        driver: values.driver,
        dsnRef: values.dsnRef,
        schemaName: values.schemaName,
        allowedTables: values.allowedTables,
        createdBy: input.actorId,
      }),
    );
  }

  async update(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
    values: {
      name?: string;
      dsnRef?: string;
      schemaName?: string;
      allowedTables?: DatabaseTableSpec[];
    };
  }): Promise<DatabaseConnection> {
    const current = await this.getByPublicId(input.orgId, input.namespaceId, input.publicId);
    const values = input.values;
    const merged = this.validated({
      name: values.name ?? current.name,
      driver: current.driver,
      dsnRef: values.dsnRef ?? current.dsnRef,
      schemaName: values.schemaName ?? current.schemaName,
      allowedTables: values.allowedTables ?? current.allowedTables,
    });
    const patch: Parameters<DatabaseConnectionRepository["update"]>[3] = {};
    if (values.name !== undefined) {
      patch.name = merged.name;
    }
    if (values.dsnRef !== undefined) {
      patch.dsnRef = merged.dsnRef;
    }
    if (values.schemaName !== undefined) {
      patch.schemaName = merged.schemaName;
    }
    if (values.allowedTables !== undefined) {
      patch.allowedTables = merged.allowedTables;
    }
    const updated = await this.deps.repository.update(
      input.orgId,
      input.namespaceId,
      current.id,
      patch,
    );
    if (updated === undefined) {
      throw NOT_FOUND();
    }
    return updated;
  }

  async softDelete(orgId: number, namespaceId: number, publicId: string): Promise<void> {
    const connection = await this.getByPublicId(orgId, namespaceId, publicId);
    await this.deps.repository.softDelete(orgId, namespaceId, connection.id);
  }

  /** Reports only stable codes: never DSN contents or driver error text. */
  async test(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<{ connectionStatus: "valid" | "invalid"; failureReason: string }> {
    const connection = await this.getByPublicId(orgId, namespaceId, publicId);
    try {
      await this.deps.connector.testConnection(this.connectorConfig(connection));
      return { connectionStatus: "valid", failureReason: "" };
    } catch (error) {
      return {
        connectionStatus: "invalid",
        failureReason: error instanceof AppError ? error.message : "connection_failed",
      };
    }
  }

  async listTables(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<Array<{ name: string; primaryKey: string; columns: string[] }>> {
    const connection = await this.getByPublicId(orgId, namespaceId, publicId);
    const connector = this.deps.connector;
    if (connector.listTables === undefined) {
      throw INVALID("database_browsing_unavailable");
    }
    return connector.listTables(this.connectorConfig(connection));
  }

  async readRows(
    orgId: number,
    namespaceId: number,
    publicId: string,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: string[][] }> {
    const connection = await this.getByPublicId(orgId, namespaceId, publicId);
    const connector = this.deps.connector;
    if (connector.readRows === undefined) {
      throw INVALID("database_browsing_unavailable");
    }
    return connector.readRows(this.connectorConfig(connection), table, offset, limit);
  }

  /**
   * Executes a readonly query and audits it on success only: the outbox row
   * carries a SQL hash, never the statement, the results or the DSN.
   */
  async queryReadonly(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    publicId: string;
    sql: string;
    params?: unknown[];
  }): Promise<{
    columns: string[];
    rows: string[][];
    truncated: boolean;
    rowCount: number;
    elapsedMs: number;
  }> {
    const connection = await this.getByPublicId(input.orgId, input.namespaceId, input.publicId);
    const connector = this.deps.connector;
    if (connector.queryReadonly === undefined) {
      throw INVALID("database_query_unavailable");
    }
    const startedAt = Date.now();
    const result = await connector.queryReadonly(
      this.connectorConfig(connection),
      input.sql,
      input.params ?? [],
    );
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    const rowCount = result.rows.length;
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: "db.query.executed",
      event_version: 1,
      aggregate_type: "database_connection",
      aggregate_id: String(connection.id),
      aggregate_version: 1,
      org_id: String(input.orgId),
      namespace_id: String(input.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: createId(),
      payload: {
        connection_id: String(connection.id),
        actor_id: String(input.actorId),
        row_count: rowCount,
        elapsed_ms: elapsedMs,
        sql_sha256: createHash("sha256").update(input.sql).digest("hex"),
        truncated: result.truncated,
      },
    };
    const outbox = this.deps.outbox ?? new PostgresOutboxWriter();
    await withTransaction(this.deps.db, (trx) => outbox.append(trx, event));
    return {
      columns: result.columns,
      rows: result.rows,
      truncated: result.truncated,
      rowCount,
      elapsedMs,
    };
  }

  async resolveForSource(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
  }): Promise<ResolvedDatabaseConnection | undefined> {
    const connection = await this.deps.repository.findByPublicId(
      input.orgId,
      input.namespaceId,
      input.publicId,
    );
    if (connection === undefined || connection.status !== "active") {
      return undefined;
    }
    return {
      dsnRef: connection.dsnRef,
      schema: connection.schemaName,
      tables: connection.allowedTables,
    };
  }

  private connectorConfig(connection: DatabaseConnection): unknown {
    return {
      dsn_ref: connection.dsnRef,
      schema: connection.schemaName,
      tables: toTableRows(connection.allowedTables),
    };
  }

  private validated(values: ConnectionValues): ConnectionValues {
    const name = values.name.trim();
    if (name === "" || name.length > 128) {
      throw INVALID("invalid_name");
    }
    if (!(DATABASE_DRIVERS as readonly string[]).includes(String(values.driver))) {
      throw INVALID("invalid_driver");
    }
    const dsnRef = values.dsnRef;
    if (typeof dsnRef !== "string" || !isAllowedSourceRef(dsnRef)) {
      throw INVALID("dsn_ref_must_start_with_SOURCE_");
    }
    const schemaName = values.schemaName;
    if (typeof schemaName !== "string" || !IDENTIFIER.test(schemaName)) {
      throw INVALID("schema_must_be_an_identifier");
    }
    const allowedTables = this.validatedTables(values.allowedTables);
    const secretError = configSecretError({
      dsn_ref: dsnRef,
      schema: schemaName,
      tables: toTableRows(allowedTables),
    });
    if (secretError !== undefined) {
      throw INVALID(secretError);
    }
    return {
      name,
      driver: values.driver,
      dsnRef,
      schemaName,
      allowedTables,
    };
  }

  /** Same rules as Task 10's connector shape check, re-run here before storing. */
  private validatedTables(value: unknown): DatabaseTableSpec[] {
    if (!Array.isArray(value) || value.length === 0) {
      throw INVALID("tables_required");
    }
    return value.map((entry, index) => {
      if (typeof entry !== "object" || entry === null) {
        throw INVALID(`table_${index}_must_be_object`);
      }
      const table = entry as Record<string, unknown>;
      if (typeof table.name !== "string" || !IDENTIFIER.test(table.name)) {
        throw INVALID(`table_${index}_name_must_be_an_identifier`);
      }
      if (typeof table.primaryKey !== "string" || !IDENTIFIER.test(table.primaryKey)) {
        throw INVALID(`table_${index}_primary_key_must_be_an_identifier`);
      }
      if (!Array.isArray(table.columns) || table.columns.length === 0) {
        throw INVALID(`table_${index}_columns_required`);
      }
      const columns = table.columns.map((column, columnIndex) => {
        if (typeof column !== "string" || !IDENTIFIER.test(column)) {
          throw INVALID(`table_${index}_column_${columnIndex}_must_be_an_identifier`);
        }
        return column;
      });
      if (!columns.includes(table.primaryKey)) {
        throw INVALID(`table_${index}_primary_key_must_be_listed`);
      }
      const where = table.where;
      if (where !== undefined && (typeof where !== "string" || where.trim() === "")) {
        throw INVALID(`table_${index}_where_must_be_string`);
      }
      if (
        typeof where === "string" &&
        (where.includes(";") ||
          where.includes("--") ||
          where.includes("/*") ||
          where.includes("*/"))
      ) {
        throw INVALID("where_must_be_a_single_condition");
      }
      return {
        name: table.name,
        primaryKey: table.primaryKey,
        columns,
        ...(where === undefined ? {} : { where }),
      };
    });
  }
}
