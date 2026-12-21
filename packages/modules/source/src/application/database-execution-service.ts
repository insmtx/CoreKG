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
import type { DatabaseConnection } from "../domain/connection.js";
import type {
  DatabaseColumnInfo,
  DatabaseConnector,
  DatabaseQueryResult,
  DatabaseSchemaPage,
} from "./connection-ports.js";
import { databaseConnectorConfig } from "./connection-service.js";
import type { DatabaseHistoryService } from "./database-history-service.js";
import type {
  DatabasePrincipalKind,
  DatabaseRecordAction,
  DatabaseResultSnapshot,
} from "./database-history-ports.js";

const MAX_SQL_BYTES = 131072;
const MAX_PARAMS = 256;

export interface DatabaseExecutionActor {
  orgId: number;
  namespaceId: number;
  principalKind: DatabasePrincipalKind;
  principalId: number;
  actorId: number;
}

export interface DatabaseQueryResultWithRecord extends DatabaseQueryResult {
  recordId: string;
}

export interface DatabaseExecutionDeps {
  db: Db;
  connections: {
    getByPublicId(
      orgId: number,
      namespaceId: number,
      publicId: string,
    ): Promise<DatabaseConnection>;
    listSchemaTables(
      orgId: number,
      namespaceId: number,
      publicId: string,
      opts?: { search?: string; offset?: number },
    ): Promise<DatabaseSchemaPage>;
    describeTable(
      orgId: number,
      namespaceId: number,
      publicId: string,
      table: string,
    ): Promise<DatabaseColumnInfo[]>;
    readRows(
      orgId: number,
      namespaceId: number,
      publicId: string,
      table: string,
      offset: number,
      limit: number,
    ): Promise<{ columns: string[]; rows: (string | null)[][] }>;
  };
  connector: DatabaseConnector;
  history: DatabaseHistoryService;
  outbox?: OutboxWriter;
}

const INVALID = (message: string): AppError =>
  new AppError("invalid_argument", 400, message);

export class DatabaseExecutionService {
  constructor(private readonly deps: DatabaseExecutionDeps) {}

  async query(
    actor: DatabaseExecutionActor,
    connectionPublicId: string,
    sql: string,
    params?: unknown[],
    requestPublicId?: string,
  ): Promise<DatabaseQueryResultWithRecord> {
    const validParams = this.validate(sql, params);
    const connection = await this.deps.connections.getByPublicId(
      actor.orgId,
      actor.namespaceId,
      connectionPublicId,
    );
    let targetHash = "";
    const startedAt = Date.now();
    try {
      targetHash = await this.deps.connector.targetFingerprint(
        databaseConnectorConfig(connection),
      );
      const result = await this.deps.connector.queryReadonly(
        databaseConnectorConfig(connection),
        sql,
        validParams,
      );
      const elapsedMs = elapsed(result.elapsedMs, startedAt);
      const rowCount = normalizedRowCount(result);
      const recordId = await this.persist(actor, connection.id, {
        action: "query",
        sql,
        params: validParams,
        success: true,
        errorCode: null,
        rowCount,
        affectedRows: result.affected ?? null,
        elapsedMs,
        truncated: result.truncated,
        targetHash,
        ...(actor.principalKind === "api_key"
          ? { result: snapshotOf(result) }
          : {}),
        ...(requestPublicId === undefined ? {} : { requestPublicId }),
      });
      return {
        ...result,
        rows: result.rows,
        rowCount,
        elapsedMs,
        recordId,
      };
    } catch (error) {
      const stable = this.stableError(error, "query_failed");
      const elapsedMs = elapsed(undefined, startedAt);
      await this.persist(actor, connection.id, {
        action: "query",
        sql,
        params: validParams,
        success: false,
        errorCode: stable.message,
        rowCount: 0,
        affectedRows: null,
        elapsedMs,
        truncated: false,
        targetHash,
        ...(requestPublicId === undefined ? {} : { requestPublicId }),
      });
      throw stable;
    }
  }

  async execute(
    actor: DatabaseExecutionActor,
    connectionPublicId: string,
    sql: string,
    params?: unknown[],
    requestPublicId?: string,
  ): Promise<DatabaseQueryResultWithRecord> {
    const validParams = this.validate(sql, params);
    const connection = await this.deps.connections.getByPublicId(
      actor.orgId,
      actor.namespaceId,
      connectionPublicId,
    );
    let targetHash = "";
    const startedAt = Date.now();
    try {
      targetHash = await this.deps.connector.targetFingerprint(
        databaseConnectorConfig(connection),
      );
      const result = await this.deps.connector.execute(
        databaseConnectorConfig(connection),
        sql,
        validParams,
      );
      const elapsedMs = elapsed(result.elapsedMs, startedAt);
      const rowCount = normalizedRowCount(result);
      const affected = result.affected ?? 0;
      const recordId = await this.persist(actor, connection.id, {
        action: "execute",
        sql,
        params: validParams,
        success: true,
        errorCode: null,
        rowCount,
        affectedRows: affected,
        elapsedMs,
        truncated: result.truncated,
        targetHash,
        ...(actor.principalKind === "api_key"
          ? { result: snapshotOf(result) }
          : {}),
        ...(requestPublicId === undefined ? {} : { requestPublicId }),
      });
      return {
        ...result,
        rows: result.rows,
        rowCount,
        elapsedMs,
        affected,
        recordId,
      };
    } catch (error) {
      const stable = this.stableError(error, "query_failed");
      const elapsedMs = elapsed(undefined, startedAt);
      await this.persist(actor, connection.id, {
        action: "execute",
        sql,
        params: validParams,
        success: false,
        errorCode: stable.message,
        rowCount: 0,
        affectedRows: null,
        elapsedMs,
        truncated: false,
        targetHash,
        ...(requestPublicId === undefined ? {} : { requestPublicId }),
      });
      throw stable;
    }
  }

  async describeTables(
    actor: DatabaseExecutionActor,
    connectionPublicId: string,
    opts: { search?: string; offset?: number } = {},
  ): Promise<DatabaseSchemaPage> {
    const connection = await this.deps.connections.getByPublicId(
      actor.orgId,
      actor.namespaceId,
      connectionPublicId,
    );
    const startedAt = Date.now();
    try {
      const page = await this.deps.connections.listSchemaTables(
        actor.orgId,
        actor.namespaceId,
        connectionPublicId,
        opts,
      );
      await this.persistSchema(actor, connection, startedAt, {
        rowCount: page.items.length,
        truncated: page.truncated,
        success: true,
        errorCode: null,
      });
      return page;
    } catch (error) {
      const stable = this.stableError(error, "query_failed");
      const targetHash = await this.fingerprint(connection);
      await this.persistSchema(
        actor,
        connection,
        startedAt,
        { rowCount: 0, truncated: false, success: false, errorCode: stable.message },
        targetHash,
      );
      throw stable;
    }
  }

  async describeColumns(
    actor: DatabaseExecutionActor,
    connectionPublicId: string,
    table: string,
  ): Promise<DatabaseColumnInfo[]> {
    const connection = await this.deps.connections.getByPublicId(
      actor.orgId,
      actor.namespaceId,
      connectionPublicId,
    );
    const startedAt = Date.now();
    try {
      const columns = await this.deps.connections.describeTable(
        actor.orgId,
        actor.namespaceId,
        connectionPublicId,
        table,
      );
      await this.persistSchema(actor, connection, startedAt, {
        rowCount: columns.length,
        truncated: false,
        success: true,
        errorCode: null,
      });
      return columns;
    } catch (error) {
      const stable = this.stableError(error, "query_failed");
      const targetHash = await this.fingerprint(connection);
      await this.persistSchema(
        actor,
        connection,
        startedAt,
        { rowCount: 0, truncated: false, success: false, errorCode: stable.message },
        targetHash,
      );
      throw stable;
    }
  }

  async readRows(
    actor: DatabaseExecutionActor,
    connectionPublicId: string,
    table: string,
    offset: number,
    limit: number,
  ): Promise<{ columns: string[]; rows: (string | null)[][] }> {
    const connection = await this.deps.connections.getByPublicId(
      actor.orgId,
      actor.namespaceId,
      connectionPublicId,
    );
    const startedAt = Date.now();
    try {
      const page = await this.deps.connections.readRows(
        actor.orgId,
        actor.namespaceId,
        connectionPublicId,
        table,
        offset,
        limit,
      );
      await this.persistSchema(actor, connection, startedAt, {
        rowCount: page.rows.length,
        truncated: false,
        success: true,
        errorCode: null,
      });
      return page;
    } catch (error) {
      const stable = this.stableError(error, "query_failed");
      const targetHash = await this.fingerprint(connection);
      await this.persistSchema(
        actor,
        connection,
        startedAt,
        { rowCount: 0, truncated: false, success: false, errorCode: stable.message },
        targetHash,
      );
      throw stable;
    }
  }

  private validate(sql: string, params: unknown[] | undefined): unknown[] {
    if (
      typeof sql !== "string" ||
      sql.trim() === "" ||
      Buffer.byteLength(sql, "utf8") > MAX_SQL_BYTES
    ) {
      throw INVALID("invalid_request");
    }
    const raw = params ?? [];
    if (!Array.isArray(raw) || raw.length > MAX_PARAMS) {
      throw INVALID("invalid_request");
    }
    for (const value of raw) {
      if (value === null || typeof value === "string" || typeof value === "boolean") {
        continue;
      }
      if (typeof value === "number" && Number.isFinite(value)) {
        continue;
      }
      throw INVALID("invalid_request");
    }
    return raw;
  }

  private async fingerprint(connection: DatabaseConnection): Promise<string> {
    try {
      return await this.deps.connector.targetFingerprint(
        databaseConnectorConfig(connection),
      );
    } catch {
      return "";
    }
  }

  private async persist(
    actor: DatabaseExecutionActor,
    connectionId: number,
    input: {
      action: "query" | "execute";
      sql: string;
      params: unknown[];
      success: boolean;
      errorCode: string | null;
      rowCount: number;
      affectedRows: number | null;
      elapsedMs: number;
      truncated: boolean;
      targetHash: string;
      result?: DatabaseResultSnapshot;
      requestPublicId?: string;
    },
  ): Promise<string> {
    const sqlSha256 = createHash("sha256").update(input.sql).digest("hex");
    const event = this.executionEvent(actor, connectionId, input.sql, sqlSha256, input);
    const outbox = this.deps.outbox ?? new PostgresOutboxWriter();
    return withTransaction(this.deps.db, async (trx) => {
      const recordId = await this.deps.history.record(
        {
          orgId: actor.orgId,
          namespaceId: actor.namespaceId,
          connectionId,
          principalKind: actor.principalKind,
          principalId: actor.principalId,
          action: input.action,
          sql: input.sql,
          parameterized: input.params.length > 0,
          success: input.success,
          errorCode: input.errorCode,
          rowCount: input.rowCount,
          affectedRows: input.affectedRows,
          elapsedMs: input.elapsedMs,
          truncated: input.truncated,
          targetHash: input.targetHash,
          ...(input.result === undefined ? {} : { result: input.result }),
          ...(input.requestPublicId === undefined
            ? {}
            : { requestPublicId: input.requestPublicId }),
        },
        trx,
      );
      await outbox.append(trx, event);
      await writeAuditLog(trx, {
        orgId: actor.orgId,
        namespaceId: actor.namespaceId,
        actorId: actor.actorId,
        action: input.action === "execute" ? "db.statement.executed" : "db.query.executed",
        resourceType: "database_connection",
        resourceId: connectionId,
        after: {
          connection_id: String(connectionId),
          actor_id: String(actor.actorId),
          principal_kind: actor.principalKind,
          principal_id: String(actor.principalId),
          action: input.action,
          success: input.success,
          error_code: input.errorCode,
          sql_sha256: sqlSha256,
          row_count: input.rowCount,
          affected_rows: input.affectedRows,
          elapsed_ms: input.elapsedMs,
          truncated: input.truncated,
        },
        traceId: event.trace_id,
      });
      return recordId;
    });
  }

  private async persistSchema(
    actor: DatabaseExecutionActor,
    connection: DatabaseConnection,
    startedAt: number,
    input: {
      rowCount: number;
      truncated: boolean;
      success: boolean;
      errorCode: string | null;
    },
    knownTargetHash?: string,
  ): Promise<void> {
    const targetHash = knownTargetHash ?? (await this.fingerprint(connection));
    const elapsedMs = elapsed(undefined, startedAt);
    const record: Parameters<DatabaseHistoryService["record"]>[0] = {
      orgId: actor.orgId,
      namespaceId: actor.namespaceId,
      connectionId: connection.id,
      principalKind: actor.principalKind,
      principalId: actor.principalId,
      action: "schema",
      sql: "",
      parameterized: false,
      success: input.success,
      errorCode: input.errorCode,
      rowCount: input.rowCount,
      affectedRows: null,
      elapsedMs,
      truncated: input.truncated,
      targetHash,
    };
    const sqlSha256 = createHash("sha256").update("").digest("hex");
    const event = this.schemaEvent(actor, connection.id, sqlSha256, input, elapsedMs);
    const outbox = this.deps.outbox ?? new PostgresOutboxWriter();
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.history.record(record, trx);
      await outbox.append(trx, event);
      await writeAuditLog(trx, {
        orgId: actor.orgId,
        namespaceId: actor.namespaceId,
        actorId: actor.actorId,
        action: "db.query.executed",
        resourceType: "database_connection",
        resourceId: connection.id,
        after: {
          connection_id: String(connection.id),
          actor_id: String(actor.actorId),
          principal_kind: actor.principalKind,
          principal_id: String(actor.principalId),
          action: "schema",
          success: input.success,
          error_code: input.errorCode,
          sql_sha256: sqlSha256,
          row_count: input.rowCount,
          elapsed_ms: elapsedMs,
          truncated: input.truncated,
        },
        traceId: event.trace_id,
      });
    });
  }

  private executionEvent(
    actor: DatabaseExecutionActor,
    connectionId: number,
    _sql: string,
    sqlSha256: string,
    input: {
      action: "query" | "execute";
      success: boolean;
      errorCode: string | null;
      rowCount: number;
      affectedRows: number | null;
      elapsedMs: number;
      truncated: boolean;
    },
  ): EventEnvelope {
    const base = {
      event_id: createId(),
      event_version: 1,
      aggregate_type: "database_connection",
      aggregate_id: String(connectionId),
      aggregate_version: 1,
      org_id: String(actor.orgId),
      namespace_id: String(actor.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: createId(),
    };
    if (input.action === "execute") {
      return {
        ...base,
        event_type: "db.statement.executed",
        payload: {
          connection_id: String(connectionId),
          actor_id: String(actor.actorId),
          principal_kind: actor.principalKind,
          affected_rows: input.affectedRows ?? 0,
          row_count: input.rowCount,
          elapsed_ms: input.elapsedMs,
          sql_sha256: sqlSha256,
          success: input.success,
          error_code: input.errorCode,
          truncated: input.truncated,
        },
      };
    }
    return {
      ...base,
      event_type: "db.query.executed",
      payload: {
        connection_id: String(connectionId),
        actor_id: String(actor.actorId),
        row_count: input.rowCount,
        elapsed_ms: input.elapsedMs,
        sql_sha256: sqlSha256,
        truncated: input.truncated,
        principal_kind: actor.principalKind,
        action: "query",
        success: input.success,
        error_code: input.errorCode,
      },
    };
  }

  private schemaEvent(
    actor: DatabaseExecutionActor,
    connectionId: number,
    sqlSha256: string,
    input: { success: boolean; errorCode: string | null; rowCount: number; truncated: boolean },
    elapsedMs: number,
  ): EventEnvelope {
    return {
      event_id: createId(),
      event_type: "db.query.executed",
      event_version: 1,
      aggregate_type: "database_connection",
      aggregate_id: String(connectionId),
      aggregate_version: 1,
      org_id: String(actor.orgId),
      namespace_id: String(actor.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: createId(),
      payload: {
        connection_id: String(connectionId),
        actor_id: String(actor.actorId),
        row_count: input.rowCount,
        elapsed_ms: elapsedMs,
        sql_sha256: sqlSha256,
        truncated: input.truncated,
        principal_kind: actor.principalKind,
        action: "schema",
        success: input.success,
        error_code: input.errorCode,
      },
    };
  }

  private stableError(error: unknown, fallback: string): AppError {
    if (error instanceof AppError) {
      return error;
    }
    return new AppError(fallback, 400, fallback);
  }
}

function elapsed(reported: number | undefined, startedAt: number): number {
  if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) {
    return Math.max(0, Math.trunc(reported));
  }
  return Math.max(0, Date.now() - startedAt);
}

function normalizedRowCount(result: DatabaseQueryResult): number {
  return typeof result.rowCount === "number" && result.rowCount >= 0
    ? result.rowCount
    : result.rows.length;
}

function snapshotOf(result: DatabaseQueryResult): DatabaseResultSnapshot {
  return { columns: result.columns, rows: result.rows, truncated: result.truncated };
}

export type { DatabaseRecordAction };
