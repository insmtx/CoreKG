import { createHash } from "node:crypto";
import {
  AppError,
  PostgresOutboxWriter,
  createId,
  withTransaction,
  writeAuditLog,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import {
  DATABASE_DRIVERS,
  toTableRows,
  type DatabaseConnection,
  type DatabaseConnectionAuthorization,
  type DatabaseConnectionAuthorizationStatus,
  type DatabaseDriver,
  type DatabaseTableSpec,
} from "../domain/connection.js";
import { configSecretError, isAllowedSourceRef } from "../domain/source.js";
import type {
  DatabaseColumnInfo,
  DatabaseConnectionCleanup,
  DatabaseConnectionRepository,
  DatabaseConnectionResolver,
  DatabaseConnector,
  DatabaseSchemaPage,
  DatabaseTestResult,
  ResolvedDatabaseConnection,
} from "./connection-ports.js";

const NOT_FOUND = (): AppError =>
  new AppError("database_connection_not_found", 404, "database_connection_not_found");
const AUTHORIZATION_NOT_FOUND = (): AppError =>
  new AppError(
    "database_connection_authorization_not_found",
    404,
    "database_connection_authorization_not_found",
  );
const DISABLED = (): AppError =>
  new AppError("database_connection_disabled", 409, "database_connection_disabled");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const CONNECTION_FAILED = (): AppError =>
  new AppError("connection_failed", 400, "connection_failed");

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function databaseConnectorConfig(
  connection: Pick<DatabaseConnection, "dsnRef" | "schemaName" | "allowedTables">,
): {
  dsn_ref: string;
  schema: string;
  tables: ReturnType<typeof toTableRows>;
} {
  return {
    dsn_ref: connection.dsnRef,
    schema: connection.schemaName,
    tables: toTableRows(connection.allowedTables),
  };
}

export interface ConnectionValues {
  name?: string;
  driver: DatabaseDriver;
  dsnRef: string;
  schemaName?: string;
  allowedTables: DatabaseTableSpec[];
}

interface ConnectionTarget {
  driver: DatabaseDriver;
  dsnRef: string;
  schemaName: string;
  allowedTables: DatabaseTableSpec[];
}

export interface ConnectionTestResult {
  connectionStatus: "valid" | "invalid";
  failureReason: string;
  version: string;
  tableCount: number;
  tablesTruncated: boolean;
  elapsedMs: number;
}

export class DatabaseConnectionService implements DatabaseConnectionResolver {
  constructor(
    private readonly deps: {
      db: Db;
      repository: DatabaseConnectionRepository;
      connector: DatabaseConnector;
      cleanup?: DatabaseConnectionCleanup;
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

  async getById(
    orgId: number,
    namespaceId: number,
    id: number,
  ): Promise<DatabaseConnection> {
    const connection = await this.deps.repository.findById(orgId, namespaceId, id);
    if (connection === undefined) {
      throw NOT_FOUND();
    }
    return connection;
  }

  /** Runtime lookup: requires an active authorization in this namespace. */
  async resolveAuthorizedByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection> {
    const connection = await this.deps.repository.findAuthorizedByPublicId(
      orgId,
      namespaceId,
      publicId,
    );
    if (connection === undefined) {
      throw NOT_FOUND();
    }
    if (connection.status !== "active") {
      throw DISABLED();
    }
    return connection;
  }

  async resolveAuthorizedById(
    orgId: number,
    namespaceId: number,
    id: number,
  ): Promise<DatabaseConnection> {
    const connection = await this.deps.repository.findAuthorizedById(orgId, namespaceId, id);
    if (connection === undefined) {
      throw NOT_FOUND();
    }
    if (connection.status !== "active") {
      throw DISABLED();
    }
    return connection;
  }

  async listAuthorized(orgId: number, namespaceId: number): Promise<DatabaseConnection[]> {
    return this.deps.repository.listAuthorized(orgId, namespaceId);
  }

  async create(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    values: ConnectionValues;
  }): Promise<DatabaseConnection> {
    const target = this.targetOf(input.values);
    const config = this.connectorConfig(target);
    let name = typeof input.values.name === "string" ? input.values.name.trim() : "";
    if (name === "") {
      const suggested = await this.deps.connector.suggestName(config).catch((error: unknown) => {
        throw this.stableError(error);
      });
      name = this.nameOf(suggested);
    } else {
      name = this.nameOf(name);
    }
    await this.deps.connector.testConnection(config).catch((error: unknown) => {
      throw this.stableError(error);
    });
    const testedAt = new Date();
    return withTransaction(this.deps.db, async (trx) => {
      const connection = await this.deps.repository.insert(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name,
        driver: target.driver,
        dsnRef: target.dsnRef,
        schemaName: target.schemaName,
        allowedTables: target.allowedTables,
        lastTestOk: true,
        lastTestedAt: testedAt,
        createdBy: input.actorId,
      });
      await this.deps.repository.insertAuthorization(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: connection.id,
        createdBy: input.actorId,
      });
      return connection;
    });
  }

  async update(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
    actorId?: number;
    values: {
      name?: string;
      driver?: DatabaseDriver;
      dsnRef?: string;
      schemaName?: string;
      allowedTables?: DatabaseTableSpec[];
    };
  }): Promise<DatabaseConnection> {
    const current = await this.getByPublicId(input.orgId, input.namespaceId, input.publicId);
    const values = input.values;
    const target = this.targetOf({
      driver: values.driver ?? current.driver,
      dsnRef: values.dsnRef ?? current.dsnRef,
      schemaName: values.schemaName ?? current.schemaName,
      allowedTables: values.allowedTables ?? current.allowedTables,
    });
    const name = values.name === undefined ? current.name : this.nameOf(values.name);
    const targetChanged =
      target.driver !== current.driver ||
      target.dsnRef !== current.dsnRef ||
      target.schemaName !== current.schemaName;
    const patch: Parameters<DatabaseConnectionRepository["update"]>[3] = {};
    if (values.name !== undefined) {
      patch.name = name;
    }
    if (values.allowedTables !== undefined) {
      patch.allowedTables = target.allowedTables;
    }

    if (targetChanged) {
      const config = this.connectorConfig(target);
      await this.deps.connector.testConnection(config).catch((error: unknown) => {
        throw this.stableError(error);
      });
      let oldFingerprint: string | null = null;
      try {
        oldFingerprint = await this.deps.connector.targetFingerprint(
          this.connectorConfig(current),
        );
      } catch {
        oldFingerprint = null;
      }
      let newFingerprint: string | null = null;
      try {
        newFingerprint = await this.deps.connector.targetFingerprint(config);
      } catch {
        newFingerprint = null;
      }
      const rotates =
        oldFingerprint === null ||
        newFingerprint === null ||
        oldFingerprint !== newFingerprint;
      if (rotates) {
        return withTransaction(this.deps.db, async (trx) => {
          await this.deps.cleanup?.cleanupConnection(trx, current.id);
          const rotated = await this.deps.repository.replaceIdentity(trx, current.id, {
            publicId: createId(),
            name,
            driver: target.driver,
            dsnRef: target.dsnRef,
            schemaName: target.schemaName,
            allowedTables: target.allowedTables,
            createdBy: input.actorId ?? current.createdBy,
          });
          const ownerAuthorization = await this.deps.repository.findAuthorization(
            current.orgId,
            current.namespaceId,
            rotated.id,
            trx,
          );
          if (ownerAuthorization === undefined) {
            await this.deps.repository.insertAuthorization(trx, {
              publicId: createId(),
              orgId: current.orgId,
              namespaceId: current.namespaceId,
              connectionId: rotated.id,
              createdBy: input.actorId ?? current.createdBy,
            });
          }
          await writeAuditLog(trx, {
            orgId: input.orgId,
            namespaceId: input.namespaceId,
            actorId: input.actorId ?? current.createdBy,
            action: "db.connection.rotated",
            resourceType: "database_connection",
            resourceId: rotated.id,
            before: {
              connection_id: String(current.id),
              connection_public_id: current.publicId,
            },
            after: {
              connection_id: String(rotated.id),
              connection_public_id: rotated.publicId,
            },
          });
          return rotated;
        });
      }
      patch.driver = target.driver;
      patch.dsnRef = target.dsnRef;
      patch.schemaName = target.schemaName;
      patch.lastTestOk = true;
      patch.lastTestedAt = new Date();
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
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.cleanup?.cleanupConnection(trx, connection.id);
      await this.deps.repository.softDelete(orgId, namespaceId, connection.id, trx);
    });
  }

  /** Reports only stable codes: never DSN contents or driver error text. */
  async test(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<ConnectionTestResult> {
    const connection = await this.getByPublicId(orgId, namespaceId, publicId);
    return this.tryTest(connection);
  }

  /** Tests an unsaved draft config without persisting a connection row. */
  async testDraft(input: { values: ConnectionValues }): Promise<ConnectionTestResult> {
    if (input.values.name !== undefined && input.values.name.trim().length > 128) {
      throw INVALID("invalid_name");
    }
    const target = this.targetOf(input.values);
    return this.tryTest(target);
  }

  private async tryTest(
    source: ConnectionTarget | DatabaseConnection,
  ): Promise<ConnectionTestResult> {
    const startedAt = Date.now();
    try {
      const result: DatabaseTestResult = await this.deps.connector.testConnection(
        this.connectorConfig(source),
      );
      const testedAt = new Date();
      if ("id" in source) {
        await this.deps.repository.update(source.orgId, source.namespaceId, source.id, {
          lastTestOk: true,
          lastTestedAt: testedAt,
        });
      }
      return {
        connectionStatus: "valid",
        failureReason: "",
        version: result.version,
        tableCount: result.tableCount,
        tablesTruncated: result.tablesTruncated,
        elapsedMs: result.elapsedMs,
      };
    } catch (error) {
      if ("id" in source) {
        await this.deps.repository.update(source.orgId, source.namespaceId, source.id, {
          lastTestOk: false,
          lastTestedAt: new Date(),
        });
      }
      return {
        connectionStatus: "invalid",
        failureReason: error instanceof AppError ? error.message : "connection_failed",
        version: "",
        tableCount: 0,
        tablesTruncated: false,
        elapsedMs: Math.max(0, Date.now() - startedAt),
      };
    }
  }

  async listSchemaTables(
    orgId: number,
    namespaceId: number,
    publicId: string,
    opts: { search?: string; offset?: number } = {},
  ): Promise<DatabaseSchemaPage> {
    const connection = await this.resolveAuthorizedByPublicId(orgId, namespaceId, publicId);
    const page = await this.deps.connector.listSchemaTables(this.connectorConfig(connection), opts);
    if (connection.allowedTables.length === 0) {
      return page;
    }
    const allowed = new Set(connection.allowedTables.map((table) => table.name));
    return { ...page, items: page.items.filter((item) => allowed.has(item.name)) };
  }

  async describeTable(
    orgId: number,
    namespaceId: number,
    publicId: string,
    table: string,
  ): Promise<DatabaseColumnInfo[]> {
    const connection = await this.resolveAuthorizedByPublicId(orgId, namespaceId, publicId);
    this.assertTableAllowed(connection, table);
    return this.deps.connector.describeTable(this.connectorConfig(connection), table);
  }

  async readRows(
    orgId: number,
    namespaceId: number,
    publicId: string,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: (string | null)[][] }> {
    const connection = await this.resolveAuthorizedByPublicId(orgId, namespaceId, publicId);
    this.assertTableAllowed(connection, table);
    return this.deps.connector.readRows(this.connectorConfig(connection), table, offset, limit);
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
    rows: (string | null)[][];
    truncated: boolean;
    rowCount: number;
    elapsedMs: number;
  }> {
    const connection = await this.resolveAuthorizedByPublicId(
      input.orgId,
      input.namespaceId,
      input.publicId,
    );
    const startedAt = Date.now();
    const result = await this.deps.connector.queryReadonly(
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
    await withTransaction(this.deps.db, async (trx) => {
      await outbox.append(trx, event);
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "db.query.executed",
        resourceType: "database_connection",
        resourceId: connection.id,
        after: {
          connection_id: String(connection.id),
          actor_id: String(input.actorId),
          action: "query",
          success: true,
          error_code: null,
          sql_sha256: createHash("sha256").update(input.sql).digest("hex"),
          row_count: rowCount,
          elapsed_ms: elapsedMs,
          truncated: result.truncated,
        },
        traceId: event.trace_id,
      });
    });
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
    const connection = await this.deps.repository.findAuthorizedByPublicId(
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

  async listAuthorizations(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnectionAuthorization[]> {
    const connection = await this.getByPublicId(orgId, namespaceId, publicId);
    return this.deps.repository.listAuthorizations(orgId, connection.id);
  }

  async grantAuthorization(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
    targetNamespaceId: number;
    actorId: number;
  }): Promise<DatabaseConnectionAuthorization> {
    const connection = await this.getByPublicId(
      input.orgId,
      input.namespaceId,
      input.publicId,
    );
    return withTransaction(this.deps.db, async (trx) => {
      const existing = await this.deps.repository.findAuthorization(
        input.orgId,
        input.targetNamespaceId,
        connection.id,
        trx,
      );
      let authorization: DatabaseConnectionAuthorization;
      let beforeStatus: DatabaseConnectionAuthorizationStatus | undefined;
      if (existing === undefined) {
        authorization = await this.deps.repository.insertAuthorization(trx, {
          publicId: createId(),
          orgId: input.orgId,
          namespaceId: input.targetNamespaceId,
          connectionId: connection.id,
          createdBy: input.actorId,
        });
      } else if (existing.status === "active") {
        return existing;
      } else {
        beforeStatus = existing.status;
        const updated = await this.deps.repository.setAuthorizationStatus(
          input.orgId,
          connection.id,
          input.targetNamespaceId,
          "active",
          trx,
        );
        if (updated === undefined) {
          throw AUTHORIZATION_NOT_FOUND();
        }
        authorization = updated;
      }
      await this.auditAuthorization(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        connection,
        targetNamespaceId: input.targetNamespaceId,
        authorization,
        action: "db.connection.authorization.granted",
        ...(beforeStatus === undefined ? {} : { beforeStatus }),
      });
      return authorization;
    });
  }

  async setAuthorizationStatus(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
    targetNamespaceId: number;
    status: "active" | "disabled";
    actorId: number;
  }): Promise<DatabaseConnectionAuthorization> {
    const connection = await this.getByPublicId(
      input.orgId,
      input.namespaceId,
      input.publicId,
    );
    return withTransaction(this.deps.db, async (trx) => {
      const existing = await this.deps.repository.findAuthorization(
        input.orgId,
        input.targetNamespaceId,
        connection.id,
        trx,
      );
      if (existing === undefined) {
        throw AUTHORIZATION_NOT_FOUND();
      }
      if (existing.status === input.status) {
        return existing;
      }
      const updated = await this.deps.repository.setAuthorizationStatus(
        input.orgId,
        connection.id,
        input.targetNamespaceId,
        input.status,
        trx,
      );
      if (updated === undefined) {
        throw AUTHORIZATION_NOT_FOUND();
      }
      await this.auditAuthorization(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        connection,
        targetNamespaceId: input.targetNamespaceId,
        authorization: updated,
        beforeStatus: existing.status,
        action:
          input.status === "active"
            ? "db.connection.authorization.granted"
            : "db.connection.authorization.disabled",
      });
      return updated;
    });
  }

  async revokeAuthorization(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
    targetNamespaceId: number;
    actorId: number;
  }): Promise<DatabaseConnectionAuthorization> {
    const connection = await this.getByPublicId(
      input.orgId,
      input.namespaceId,
      input.publicId,
    );
    return withTransaction(this.deps.db, async (trx) => {
      const existing = await this.deps.repository.findAuthorization(
        input.orgId,
        input.targetNamespaceId,
        connection.id,
        trx,
      );
      if (existing === undefined) {
        throw AUTHORIZATION_NOT_FOUND();
      }
      if (existing.status === "revoked") {
        return existing;
      }
      const updated = await this.deps.repository.setAuthorizationStatus(
        input.orgId,
        connection.id,
        input.targetNamespaceId,
        "revoked",
        trx,
      );
      if (updated === undefined) {
        throw AUTHORIZATION_NOT_FOUND();
      }
      await this.auditAuthorization(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        connection,
        targetNamespaceId: input.targetNamespaceId,
        authorization: updated,
        beforeStatus: existing.status,
        action: "db.connection.authorization.revoked",
      });
      return updated;
    });
  }

  private async auditAuthorization(
    trx: Parameters<typeof writeAuditLog>[0],
    input: {
      orgId: number;
      namespaceId: number;
      actorId: number;
      connection: DatabaseConnection;
      targetNamespaceId: number;
      authorization: DatabaseConnectionAuthorization;
      beforeStatus?: DatabaseConnectionAuthorizationStatus;
      action: string;
    },
  ): Promise<void> {
    await writeAuditLog(trx, {
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      actorId: input.actorId,
      action: input.action,
      resourceType: "database_connection",
      resourceId: input.connection.id,
      ...(input.beforeStatus === undefined
        ? {}
        : { before: { authorization_status: input.beforeStatus } }),
      after: {
        connection_id: String(input.connection.id),
        connection_public_id: input.connection.publicId,
        target_namespace_id: String(input.targetNamespaceId),
        authorization_id: String(input.authorization.id),
        authorization_status: input.authorization.status,
      },
    });
  }

  private connectorConfig(
    connection: Pick<DatabaseConnection, "dsnRef" | "schemaName" | "allowedTables">,
  ): {
    dsn_ref: string;
    schema: string;
    tables: ReturnType<typeof toTableRows>;
  } {
    return databaseConnectorConfig(connection);
  }

  private assertTableAllowed(connection: DatabaseConnection, table: string): void {
    if (
      connection.allowedTables.length > 0 &&
      !connection.allowedTables.some((entry) => entry.name === table)
    ) {
      throw new AppError("table_not_allowed", 400, "table_not_allowed");
    }
  }

  private nameOf(value: string | undefined): string {
    const name = (value ?? "").trim();
    if (name === "" || name.length > 128) {
      throw INVALID("invalid_name");
    }
    return name;
  }

  private targetOf(values: ConnectionValues): ConnectionTarget {
    const driver = values.driver;
    if (!(DATABASE_DRIVERS as readonly string[]).includes(String(driver))) {
      throw INVALID("invalid_driver");
    }
    const dsnRef = values.dsnRef;
    if (typeof dsnRef !== "string" || !isAllowedSourceRef(dsnRef)) {
      throw INVALID("dsn_ref_must_start_with_SOURCE_");
    }
    const rawSchema = values.schemaName ?? "";
    if (typeof rawSchema !== "string") {
      throw INVALID("schema_must_be_an_identifier");
    }
    const schema = rawSchema.trim() === "" ? this.defaultSchema(driver) : rawSchema.trim();
    if (
      !(
        schema === "" &&
        (driver === "mysql" || driver === "mariadb" || driver === "clickhouse")
      ) &&
      !IDENTIFIER.test(schema)
    ) {
      throw INVALID("schema_must_be_an_identifier");
    }
    const allowedTables = this.validatedTables(values.allowedTables);
    const secretError = configSecretError({
      dsn_ref: dsnRef,
      schema,
      tables: toTableRows(allowedTables),
    });
    if (secretError !== undefined) {
      throw INVALID(secretError);
    }
    return { driver, dsnRef, schemaName: schema, allowedTables };
  }

  private defaultSchema(driver: DatabaseDriver): string {
    if (driver === "postgres") {
      return "public";
    }
    return "";
  }

  /** Same rules as the connector shape check, re-run here before storing. */
  private validatedTables(value: unknown): DatabaseTableSpec[] {
    if (!Array.isArray(value)) {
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
      let primaryKey: string | undefined;
      if (table.primaryKey !== undefined) {
        if (typeof table.primaryKey !== "string" || !IDENTIFIER.test(table.primaryKey)) {
          throw INVALID(`table_${index}_primary_key_must_be_an_identifier`);
        }
        primaryKey = table.primaryKey;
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
      let keyColumns: string[] | undefined;
      if (table.keyColumns !== undefined) {
        if (!Array.isArray(table.keyColumns) || table.keyColumns.length === 0) {
          throw INVALID(`table_${index}_key_columns_required`);
        }
        keyColumns = table.keyColumns.map((column, columnIndex) => {
          if (typeof column !== "string" || !IDENTIFIER.test(column)) {
            throw INVALID(`table_${index}_key_column_${columnIndex}_must_be_an_identifier`);
          }
          return column;
        });
      }
      if (primaryKey !== undefined && !columns.includes(primaryKey)) {
        throw INVALID(`table_${index}_primary_key_must_be_listed`);
      }
      if (keyColumns !== undefined && !keyColumns.every((column) => columns.includes(column))) {
        throw INVALID(`table_${index}_key_columns_must_be_listed`);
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
        ...(primaryKey === undefined ? {} : { primaryKey }),
        ...(keyColumns === undefined ? {} : { keyColumns }),
        columns,
        ...(where === undefined ? {} : { where }),
      };
    });
  }

  private stableError(error: unknown): AppError {
    return error instanceof AppError ? error : CONNECTION_FAILED();
  }
}

