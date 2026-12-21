import { createId } from "@corekg/framework";
import {
  AppError,
  createServer,
  type Db,
  type NamespacePluginGate,
  type OutboxWriter,
} from "@corekg/framework";
import { parseEvent, type EventEnvelope } from "@corekg/contracts";
import { describe, expect, it } from "vitest";
import { DatabaseConnectionService } from "../src/application/connection-service.js";
import { DatabaseAgentService } from "../src/application/database-agent-service.js";
import type {
  DatabaseConnectionCleanup,
  DatabaseConnectionRepository,
  DatabaseConnector,
} from "../src/application/connection-ports.js";
import { DatabaseExecutionService } from "../src/application/database-execution-service.js";
import { DatabaseGrantService } from "../src/application/database-grant-service.js";
import type {
  ApiKeyDirectory,
  ApiKeyDirectoryEntry,
  DatabaseGrantRepository,
} from "../src/application/database-grant-ports.js";
import { DatabaseHistoryService } from "../src/application/database-history-service.js";
import type {
  DatabaseHistoryRepository,
  DatabaseRecordRow,
  DatabaseRecordSummary,
  DatabaseSavedQuery,
} from "../src/application/database-history-ports.js";
import { DatabaseRequestGrantEffects } from "../src/application/database-request-effects.js";
import type {
  DatabaseQueryRequest,
  DatabaseRequestRepository,
  DatabaseRequestView,
} from "../src/application/database-request-ports.js";
import { DatabaseRequestService } from "../src/application/database-request-service.js";
import type { NamespaceAccess, NamespacePrincipal } from "../src/application/namespace-access.js";
import type { Trx } from "../src/application/ports.js";
import type { DatabaseConnection } from "../src/domain/connection.js";
import type { DatabaseConnectionGrant } from "../src/domain/database-grant.js";
import { registerDatabaseRoutes } from "../src/interfaces/database.routes.js";
import type { SourcePrincipal } from "../src/interfaces/source.routes.js";

const fakeTrx = {
  getExecutor() {
    return this;
  },
  withPlugins() {
    return this;
  },
  transformQuery(node: unknown) {
    return node;
  },
  compileQuery(node: unknown) {
    return node;
  },
  executeQuery: async () => ({ rows: [], numAffectedRows: 0n }),
};

const TTL_MS = 5 * 60 * 1000;
const keys: ApiKeyDirectoryEntry[] = [
  { id: 11, publicId: "kp1", name: "alpha" },
  { id: 12, publicId: "kp2", name: "beta" },
  { id: 13, publicId: "kp3", name: "gamma" },
];

const initialConnection: DatabaseConnection = {
  id: 5,
  publicId: "conn1",
  orgId: 1,
  namespaceId: 2,
  name: "orders",
  driver: "postgres",
  dsnRef: "SOURCE_ORDERS",
  schemaName: "public",
  allowedTables: [],
  status: "active",
  lastTestOk: null,
  lastTestedAt: null,
  createdBy: 1,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
};

function fakeConnectionRepository(rows: Map<string, DatabaseConnection>): DatabaseConnectionRepository & {
  rows: Map<string, DatabaseConnection>;
} {
  let nextId = 10;
  return {
    rows,
    async list(namespaceId) {
      return [...rows.values()].filter(
        (connection) => connection.namespaceId === namespaceId && connection.status !== "deleted",
      );
    },
    async findById(_orgId, _namespaceId, id) {
      return [...rows.values()].find(
        (connection) => connection.id === id && connection.status !== "deleted",
      );
    },
    async findByPublicId(orgId, namespaceId, publicId) {
      const found = rows.get(publicId);
      if (
        found === undefined ||
        found.orgId !== orgId ||
        found.namespaceId !== namespaceId ||
        found.status === "deleted"
      ) {
        return undefined;
      }
      return found;
    },
    async insert(_trx, input) {
      const connection: DatabaseConnection = {
        id: nextId,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name: input.name,
        driver: input.driver,
        dsnRef: input.dsnRef,
        schemaName: input.schemaName,
        allowedTables: input.allowedTables,
        status: "active",
        lastTestOk: input.lastTestOk ?? null,
        lastTestedAt: input.lastTestedAt ?? null,
        createdBy: input.createdBy,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-02T00:00:00.000Z"),
      };
      nextId += 1;
      rows.set(input.publicId, connection);
      return connection;
    },
    async update(_orgId, _namespaceId, id, patch) {
      const found = [...rows.values()].find(
        (connection) => connection.id === id && connection.status !== "deleted",
      );
      if (found === undefined) {
        return undefined;
      }
      const updated: DatabaseConnection = {
        ...found,
        ...(patch.driver === undefined ? {} : { driver: patch.driver }),
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.dsnRef === undefined ? {} : { dsnRef: patch.dsnRef }),
        ...(patch.schemaName === undefined ? {} : { schemaName: patch.schemaName }),
        ...(patch.allowedTables === undefined ? {} : { allowedTables: patch.allowedTables }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.lastTestOk === undefined ? {} : { lastTestOk: patch.lastTestOk }),
        ...(patch.lastTestedAt === undefined ? {} : { lastTestedAt: patch.lastTestedAt }),
      };
      rows.set(updated.publicId, updated);
      return updated;
    },
    async replaceIdentity(_trx, oldId, input) {
      const old = [...rows.values()].find((connection) => connection.id === oldId);
      if (old === undefined) {
        throw new AppError("database_connection_not_found", 404, "database_connection_not_found");
      }
      rows.set(old.publicId, { ...old, status: "deleted" });
      const connection: DatabaseConnection = {
        id: nextId,
        publicId: input.publicId,
        orgId: old.orgId,
        namespaceId: old.namespaceId,
        name: input.name,
        driver: input.driver,
        dsnRef: input.dsnRef,
        schemaName: input.schemaName,
        allowedTables: input.allowedTables,
        status: "active",
        lastTestOk: true,
        lastTestedAt: new Date("2026-01-03T00:00:00.000Z"),
        createdBy: input.createdBy,
        createdAt: new Date("2026-01-03T00:00:00.000Z"),
        updatedAt: new Date("2026-01-03T00:00:00.000Z"),
      };
      nextId += 1;
      rows.set(connection.publicId, connection);
      return connection;
    },
    async softDelete(_orgId, _namespaceId, id) {
      const found = [...rows.values()].find((connection) => connection.id === id);
      if (found !== undefined) {
        rows.set(found.publicId, { ...found, status: "deleted" });
      }
    },
  };
}

function fakeGrantRepository(): DatabaseGrantRepository & { rows: DatabaseConnectionGrant[] } {
  const rows: DatabaseConnectionGrant[] = [];
  let nextId = 1;
  const timestamp = new Date("2026-01-03T00:00:00.000Z");
  const active = (orgId: number, namespaceId: number, connectionId: number) =>
    rows.filter(
      (row) =>
        row.orgId === orgId &&
        row.namespaceId === namespaceId &&
        row.connectionId === connectionId &&
        row.status === "active",
    );
  return {
    rows,
    async listActiveByConnection(orgId, namespaceId, connectionId) {
      return active(orgId, namespaceId, connectionId);
    },
    async upsertDefault(_trx, input) {
      const existing = active(input.orgId, input.namespaceId, input.connectionId).find(
        (row) => row.apiKeyId === null,
      );
      if (existing !== undefined) {
        existing.level = input.level;
        existing.updatedAt = timestamp;
        return existing;
      }
      const created: DatabaseConnectionGrant = {
        id: nextId++,
        publicId: `gp${nextId}`,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        apiKeyId: null,
        level: input.level,
        status: "active",
        createdBy: input.actorId,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      rows.push(created);
      return created;
    },
    async removeDefault(_trx, input) {
      for (const row of active(input.orgId, input.namespaceId, input.connectionId)) {
        if (row.apiKeyId === null) {
          row.status = "archived";
          row.updatedAt = timestamp;
        }
      }
    },
    async upsertOverride(_trx, input) {
      const existing = active(input.orgId, input.namespaceId, input.connectionId).find(
        (row) => row.apiKeyId === input.apiKeyId,
      );
      if (existing !== undefined) {
        existing.level = input.level;
        existing.updatedAt = timestamp;
        return existing;
      }
      const created: DatabaseConnectionGrant = {
        id: nextId++,
        publicId: `gp${nextId}`,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        apiKeyId: input.apiKeyId,
        level: input.level,
        status: "active",
        createdBy: input.actorId,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      rows.push(created);
      return created;
    },
    async removeOverride(_trx, input) {
      for (const row of active(input.orgId, input.namespaceId, input.connectionId)) {
        if (row.apiKeyId === input.apiKeyId) {
          row.status = "archived";
          row.updatedAt = timestamp;
        }
      }
    },
  };
}

function fakeRequestRepository(
  apiKeyInfo: (id: number) => ApiKeyDirectoryEntry | undefined,
  connectionInfo: (id: number) => DatabaseConnection | undefined,
): DatabaseRequestRepository & { rows: DatabaseQueryRequest[] } {
  const rows: DatabaseQueryRequest[] = [];
  let nextId = 1;
  const expiredAnswered = (row: DatabaseQueryRequest, now: Date): boolean =>
    ["granted", "completed", "denied", "failed", "unknown"].includes(row.status) &&
    row.answer !== null &&
    row.consumedAt === null &&
    row.responseExpiresAt !== null &&
    row.responseExpiresAt.getTime() > now.getTime();
  const clone = (row: DatabaseQueryRequest): DatabaseQueryRequest => ({
    ...row,
    params: [...row.params],
  });
  const viewOf = (row: DatabaseQueryRequest): DatabaseRequestView => {
    const key = apiKeyInfo(row.apiKeyId);
    const connection = row.connectionId === null ? undefined : connectionInfo(row.connectionId);
    return {
      ...clone(row),
      apiKeyPublicId: key?.publicId ?? `kp${row.apiKeyId}`,
      apiKeyName: key?.name ?? `key${row.apiKeyId}`,
      connectionPublicId: connection?.publicId ?? null,
      connectionName: connection?.name ?? null,
    };
  };
  return {
    rows,
    async expireStale(_trx, apiKeyId, now, responseExpiresAt) {
      for (const row of rows) {
        if (row.apiKeyId !== apiKeyId) {
          continue;
        }
        if (row.status === "pending" && row.expiresAt.getTime() <= now.getTime()) {
          row.status = "unavailable";
          row.answer = null;
          row.responseExpiresAt = null;
          row.updatedAt = now;
        } else if (row.status === "executing" && row.expiresAt.getTime() <= now.getTime()) {
          row.status = "unknown";
          row.answer = { retry: false };
          row.responseExpiresAt = responseExpiresAt;
          row.updatedAt = now;
        }
      }
    },
    async countOutstanding(_trx, orgId, now) {
      return rows.filter(
        (row) =>
          row.orgId === orgId &&
          ((row.status === "pending" && row.expiresAt.getTime() > now.getTime()) ||
            row.status === "executing" ||
            expiredAnswered(row, now)),
      ).length;
    },
    async insert(_trx, input) {
      const conflict = rows.some(
        (row) =>
          row.apiKeyId === input.apiKeyId &&
          (row.status === "pending" || row.status === "executing"),
      );
      if (conflict) {
        return undefined;
      }
      const row: DatabaseQueryRequest = {
        id: nextId++,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        apiKeyId: input.apiKeyId,
        requestKind: input.requestKind,
        action: input.action,
        reason: input.reason,
        sql: input.sql,
        params: [...input.params],
        paramsText: input.paramsText,
        targetHash: input.targetHash,
        status: "pending",
        answer: null,
        responseExpiresAt: null,
        resolvedBy: null,
        resolvedAt: null,
        consumedAt: null,
        expiresAt: input.expiresAt,
        createdAt: input.now,
        updatedAt: input.now,
      };
      rows.push(row);
      return clone(row);
    },
    async findScope(orgId, namespaceId, publicId) {
      const row = rows.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.namespaceId === namespaceId &&
          entry.publicId === publicId,
      );
      return row === undefined ? undefined : clone(row);
    },
    async findView(orgId, namespaceId, publicId) {
      const row = rows.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.namespaceId === namespaceId &&
          entry.publicId === publicId,
      );
      return row === undefined ? undefined : viewOf(row);
    },
    async listViews(orgId, namespaceId, status, now) {
      return rows
        .filter(
          (row) =>
            row.orgId === orgId &&
            row.namespaceId === namespaceId &&
            row.status === status &&
            (status !== "pending" || row.expiresAt.getTime() > now.getTime()),
        )
        .sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
        )
        .map(viewOf);
    },
    async claimPending(_trx, input) {
      const row = rows.find(
        (entry) =>
          entry.orgId === input.orgId &&
          entry.namespaceId === input.namespaceId &&
          entry.publicId === input.publicId &&
          entry.status === "pending" &&
          entry.expiresAt.getTime() > input.now.getTime(),
      );
      if (row === undefined) {
        return undefined;
      }
      row.status = "executing";
      row.expiresAt = input.executingUntil;
      row.resolvedBy = input.actorId;
      row.resolvedAt = input.now;
      row.updatedAt = input.now;
      return clone(row);
    },
    async finish(_trx, id, input) {
      const row = rows.find((entry) => entry.id === id);
      if (row === undefined) {
        return;
      }
      row.status = input.status;
      row.answer = input.answer;
      row.responseExpiresAt = input.responseExpiresAt;
      row.updatedAt = input.now;
    },
    async findForApiKey(orgId, apiKeyId, publicId) {
      const row = rows.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.apiKeyId === apiKeyId &&
          entry.publicId === publicId,
      );
      return row === undefined ? undefined : clone(row);
    },
    async consumeAnswer(_trx, id, now) {
      const row = rows.find((entry) => entry.id === id);
      if (
        row === undefined ||
        row.consumedAt !== null ||
        row.answer === null ||
        !["granted", "completed", "denied", "failed", "unknown"].includes(row.status) ||
        row.responseExpiresAt === null ||
        row.responseExpiresAt.getTime() <= now.getTime()
      ) {
        return false;
      }
      row.consumedAt = now;
      row.updatedAt = now;
      return true;
    },
    async markStaleExecuting(_trx, input) {
      const row = rows.find(
        (entry) =>
          entry.orgId === input.orgId &&
          entry.apiKeyId === input.apiKeyId &&
          entry.publicId === input.publicId &&
          entry.status === "executing" &&
          entry.expiresAt.getTime() <= input.now.getTime(),
      );
      if (row === undefined) {
        return undefined;
      }
      row.status = "unknown";
      row.answer = input.answer;
      row.responseExpiresAt = input.responseExpiresAt;
      row.updatedAt = input.now;
      return clone(row);
    },
    async invalidateForApiKey(_trx, apiKeyId, now) {
      for (const row of rows) {
        if (row.apiKeyId !== apiKeyId) {
          continue;
        }
        const answered =
          ["granted", "completed", "denied", "failed", "unknown"].includes(row.status) &&
          row.answer !== null &&
          row.consumedAt === null;
        if (row.status === "pending" || answered) {
          row.status = "unavailable";
          row.answer = null;
          row.responseExpiresAt = null;
          row.updatedAt = now;
        }
      }
    },
    async completeAccessRequest(_trx, input) {
      const row = rows.find(
        (entry) =>
          entry.publicId === input.requestPublicId &&
          entry.apiKeyId === input.apiKeyId &&
          entry.connectionId === null &&
          entry.requestKind === "access" &&
          (entry.status === "pending" || entry.status === "unavailable") &&
          entry.answer === null &&
          entry.consumedAt === null &&
          entry.expiresAt.getTime() > input.now.getTime(),
      );
      if (row === undefined) {
        return;
      }
      const connection = connectionInfo(input.connectionId);
      if (connection === undefined) {
        return;
      }
      row.status = "granted";
      row.answer = { connection: { id: connection.publicId, name: connection.name } };
      row.responseExpiresAt = new Date(input.now.getTime() + TTL_MS);
      row.resolvedAt = row.resolvedAt ?? input.now;
      row.updatedAt = input.now;
    },
  };
}

function fakeHistoryRepository(): DatabaseHistoryRepository & {
  records: DatabaseRecordRow[];
  saved: DatabaseSavedQuery[];
} {
  const records: DatabaseRecordRow[] = [];
  const saved: DatabaseSavedQuery[] = [];
  let nextId = 1;
  let nextSavedId = 1;
  const now = new Date("2026-01-03T00:00:00.000Z");
  const summary = (row: DatabaseRecordRow): DatabaseRecordSummary => {
    const { result: _result, requestPublicId: _request, status: _status, ...rest } = row;
    void _result;
    void _request;
    void _status;
    return { ...rest, hasResult: row.result !== null };
  };
  return {
    records,
    saved,
    async insertRecord(_trx, input) {
      const row: DatabaseRecordRow = {
        id: nextId++,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        principalKind: input.principalKind,
        principalId: input.principalId,
        action: input.action,
        sql: input.sql,
        sqlComplete: input.sqlComplete,
        parameterized: input.parameterized,
        sqlSha256: input.sqlSha256,
        success: input.success,
        errorCode: input.errorCode ?? null,
        rowCount: input.rowCount,
        affectedRows: input.affectedRows ?? null,
        elapsedMs: input.elapsedMs,
        truncated: input.truncated,
        targetHash: input.targetHash,
        hasResult: input.result !== null && input.result !== undefined,
        createdAt: now,
        result: input.result ?? null,
        requestPublicId: input.requestPublicId ?? null,
        status: "active",
      };
      records.push(row);
      return summary(row);
    },
    async trimRecords(_trx, connectionId, keep) {
      const active = records
        .filter((row) => row.connectionId === connectionId && row.status === "active")
        .sort((a, b) => b.id - a.id);
      for (const row of active.slice(keep)) {
        row.status = "archived";
        row.result = null;
        row.hasResult = false;
      }
    },
    async trimSnapshots(_trx, connectionId, keep) {
      const withResult = records
        .filter(
          (row) =>
            row.connectionId === connectionId && row.status === "active" && row.result !== null,
        )
        .sort((a, b) => b.id - a.id);
      for (const row of withResult.slice(keep)) {
        row.result = null;
        row.hasResult = false;
      }
    },
    async listRecords(orgId, namespaceId, connectionId, targetHash, limit) {
      return records
        .filter(
          (row) =>
            row.orgId === orgId &&
            row.namespaceId === namespaceId &&
            row.connectionId === connectionId &&
            row.targetHash === targetHash &&
            row.status === "active",
        )
        .sort((a, b) => b.id - a.id)
        .slice(0, limit)
        .map(summary);
    },
    async findRecordByPublicId(orgId, namespaceId, publicId) {
      return records.find(
        (row) =>
          row.orgId === orgId && row.namespaceId === namespaceId && row.publicId === publicId,
      );
    },
    async insertSavedQuery(_trx, input) {
      const existing = saved.find(
        (row) =>
          row.connectionId === input.connectionId &&
          row.sqlSha256 === input.sqlSha256 &&
          row.status === "active",
      );
      if (existing !== undefined) {
        existing.updatedAt = now;
        return existing;
      }
      const row: DatabaseSavedQuery = {
        id: nextSavedId++,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        createdBy: input.actorId,
        sql: input.sql,
        sqlSha256: input.sqlSha256,
        status: "active",
        createdAt: now,
        updatedAt: now,
      };
      saved.push(row);
      return row;
    },
    async listSavedQueries(orgId, namespaceId, connectionId) {
      return saved.filter(
        (row) =>
          row.orgId === orgId &&
          row.namespaceId === namespaceId &&
          row.connectionId === connectionId &&
          row.status === "active",
      );
    },
    async archiveSavedQuery(orgId, namespaceId, connectionId, publicId) {
      for (const row of saved) {
        if (
          row.orgId === orgId &&
          row.namespaceId === namespaceId &&
          row.connectionId === connectionId &&
          row.publicId === publicId &&
          row.status === "active"
        ) {
          row.status = "archived";
          row.updatedAt = now;
        }
      }
    },
  };
}

function harness(options: { pluginEnabled?: boolean; principal?: SourcePrincipal } = {}) {
  const connectionRows = new Map<string, DatabaseConnection>([
    [initialConnection.publicId, initialConnection],
  ]);
  const connectionRepository = fakeConnectionRepository(connectionRows);
  const grantRepository = fakeGrantRepository();
  let fingerprintOverride: string | null = null;
  const queryCalls: { sql: string; params: unknown[] }[] = [];
  const executeCalls: { sql: string; params: unknown[] }[] = [];
  const connector: DatabaseConnector = {
    async testConnection() {
      return { version: "PostgreSQL 16", tableCount: 1, tablesTruncated: false, elapsedMs: 1 };
    },
    async targetFingerprint(config) {
      if (fingerprintOverride !== null) {
        return fingerprintOverride;
      }
      const value = config as { dsn_ref?: string; schema?: string };
      return `${value.dsn_ref ?? ""}|${value.schema ?? ""}`;
    },
    async suggestName() {
      return "suggested";
    },
    async listSchemaTables() {
      return { items: [{ name: "orders" }], truncated: false, offset: 0 };
    },
    async describeTable() {
      return [{ name: "id", dataType: "integer", nullable: false, primaryKey: true }];
    },
    listTables() {
      return [{ name: "orders", primaryKey: "id", columns: ["id", "amount"] }];
    },
    async readRows() {
      return { columns: ["id"], rows: [["1"]] };
    },
    async queryReadonly(_config, sql, params = []) {
      queryCalls.push({ sql, params });
      if (sql.includes("fail")) {
        throw new AppError("query_failed", 400, "query_failed");
      }
      return {
        columns: ["id", "amount"],
        rows: [["1", "10"]],
        truncated: false,
        rowCount: 1,
        elapsedMs: 2,
      };
    },
    async execute(_config, sql, params = []) {
      executeCalls.push({ sql, params });
      if (sql.includes("fail")) {
        throw new AppError("query_failed", 400, "query_failed");
      }
      return {
        columns: [],
        rows: [],
        truncated: false,
        rowCount: 0,
        elapsedMs: 1,
        affected: 1,
      };
    },
    validateReadonlyQuery(sql) {
      const trimmed = sql.trim();
      if (
        !/^(select|with)\b/i.test(trimmed) ||
        trimmed.includes(";") ||
        /\b(insert|update|delete|drop|alter|create|truncate)\b/i.test(trimmed)
      ) {
        throw new AppError("read_only_statement", 400, "read_only_statement");
      }
    },
  };

  const events: EventEnvelope[] = [];
  const outbox: OutboxWriter = {
    async append(_trx, event) {
      events.push(event);
    },
  };
  let transactions = 0;
  const db = {
    transaction: () => ({
      execute: async <T>(fn: (trx: Trx) => Promise<T>): Promise<T> => {
        transactions += 1;
        return fn(fakeTrx as unknown as Trx);
      },
    }),
  } as unknown as Db;

  const cleanupCalls: number[] = [];
  const cleanup: DatabaseConnectionCleanup = {
    async cleanupConnection(_trx, connectionId) {
      cleanupCalls.push(connectionId);
    },
  };
  const connections = new DatabaseConnectionService({
    db,
    repository: connectionRepository,
    connector,
    cleanup,
    outbox,
  });
  const historyRepository = fakeHistoryRepository();
  const history = new DatabaseHistoryService({
    db,
    repository: historyRepository,
    connections,
    connector,
  });
  const execution = new DatabaseExecutionService({
    db,
    connections,
    connector,
    history,
    outbox,
  });

  let now = new Date("2026-01-03T00:00:00.000Z");
  const clock = () => now;
  const keyInfo = (id: number) => keys.find((key) => key.id === id);
  const connectionInfo = (id: number) =>
    [...connectionRows.values()].find((connection) => connection.id === id);
  const requestRepository = fakeRequestRepository(keyInfo, connectionInfo);
  const effects = new DatabaseRequestGrantEffects(requestRepository, clock);
  const apiKeys: ApiKeyDirectory = {
    async resolve(orgId, publicIds) {
      if (orgId !== 1) {
        return new Map();
      }
      const wanted = new Set(publicIds);
      return new Map(
        keys
          .filter((key) => wanted.has(key.publicId))
          .map((key) => [key.publicId, key]),
      );
    },
    async list(orgId) {
      return orgId === 1 ? keys : [];
    },
  };
  const grants = new DatabaseGrantService({
    db,
    repository: grantRepository,
    connections,
    apiKeys,
    effects,
    outbox,
  });
  const authorized: string[] = [];
  const readableChecks: { principal: NamespacePrincipal; namespaceId: number }[] = [];
  const namespaceState = { denyRead: false };
  const namespaceAccess: NamespaceAccess = {
    async requireRead(principal, namespaceId) {
      readableChecks.push({ principal, namespaceId });
      if (namespaceState.denyRead) {
        throw new AppError("permission_denied", 403, "permission_denied");
      }
    },
    async listReadableNamespaceIds() {
      return [2];
    },
  };
  const requests = new DatabaseRequestService({
    db,
    repository: requestRepository,
    connections,
    grants,
    execution,
    connector,
    namespaceAccess,
    outbox,
    now: clock,
  });

  const pluginEnabled = options.pluginEnabled ?? true;
  const gateCalls: string[] = [];
  const gate: NamespacePluginGate = {
    isEnabled: async () => pluginEnabled,
    isAnyEnabled: async () => pluginEnabled,
    requireEnabled: async (namespaceId, key) => {
      gateCalls.push(`${namespaceId}:${key}`);
      if (!pluginEnabled) {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      }
    },
  };
  const app = createServer({
    service: "database-requests-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerDatabaseRoutes(app, {
    connections,
    grants,
    execution,
    history,
    requests,
    authenticator: {
      authenticate: async () => {},
      principalOf: () => options.principal ?? { kind: "user", userId: 7, orgId: 1 },
    },
    spaces: {
      resolve: async (_orgId, publicIds) =>
        publicIds[0] === "ns1" ? [2] : publicIds[0] === "ns2" ? [3] : [],
      publicIds: async (_orgId, ids) => new Map(ids.map((id) => [id, `ns${id}`])),
    },
    authorizer: {
      require: async (input) => {
        authorized.push(
          `${input.action}:${input.resourceType}:${input.resourceId}:${input.namespaceId}`,
        );
      },
    },
    gate,
  });

  const actor = { orgId: 1, namespaceId: 2, actorId: 7 };
  const keyActor = (apiKeyId: number) => ({ orgId: 1, namespaceId: 2, apiKeyId });
  return {
    app,
    service: requests,
    connections,
    grants,
    execution,
    history,
    requestRepo: requestRepository,
    connectionRepo: connectionRepository,
    grantRepo: grantRepository,
    historyRepo: historyRepository,
    events,
    queryCalls,
    executeCalls,
    cleanupCalls,
    authorized,
    readableChecks,
    namespaceAccess,
    namespaceState,
    gateCalls,
    actor,
    keyActor,
    clock,
    setNow(value: Date) {
      now = value;
    },
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    setFingerprint(value: string | null) {
      fingerprintOverride = value;
    },
    transactions: () => transactions,
    clearEvents() {
      events.length = 0;
      queryCalls.length = 0;
      executeCalls.length = 0;
    },
  };
}

async function grantAsk(
  h: ReturnType<typeof harness>,
  apiKeyPublicId = "kp1",
): Promise<void> {
  await h.grants.setApiKeyLevel({
    orgId: 1,
    namespaceId: 2,
    connection: "conn1",
    apiKeyPublicId,
    level: "ask",
    actorId: 7,
  });
  h.clearEvents();
}

describe("database capability workflow", () => {
  it("covers connect, browse, query, write, saved query, grant, agent ask, approval and one-time claim", async () => {
    const h = harness();
    const connection = await h.connections.create({
      orgId: 1,
      namespaceId: 2,
      actorId: 7,
      values: { name: "workflow", driver: "postgres", dsnRef: "SOURCE_WORKFLOW", allowedTables: [] },
    });

    const tables = await h.connections.listSchemaTables(1, 2, connection.publicId, { search: "ord" });
    expect(tables.items).toEqual([{ name: "orders" }]);
    const columns = await h.connections.describeTable(1, 2, connection.publicId, "orders");
    expect(columns[0]?.primaryKey).toBe(true);

    const workflowActor = { orgId: 1, namespaceId: 2, actorId: 7, principalKind: "user" as const, principalId: 7 };
    const queried = await h.execution.query(workflowActor, connection.publicId, "select id from orders", []);
    expect(queried.rows).toEqual([["1", "10"]]);
    expect(queried.recordId).not.toBe("");

    const written = await h.execution.execute(
      workflowActor,
      connection.publicId,
      "update orders set amount = $1 where id = $2",
      [10, 1],
    );
    expect(written.affected).toBe(1);

    const saved = await h.history.saveQuery(
      1,
      2,
      connection.publicId,
      7,
      "select id, amount from orders",
    );
    expect((await h.history.listSaved(1, 2, connection.publicId)).map((row) => row.publicId)).toEqual([
      saved.publicId,
    ]);
    await h.history.removeSaved(1, 2, connection.publicId, saved.publicId);
    expect(await h.history.listSaved(1, 2, connection.publicId)).toEqual([]);

    await h.grants.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: connection.publicId,
      apiKeyPublicId: "kp1",
      level: "ask",
      actorId: 7,
    });
    h.clearEvents();

    const agent = new DatabaseAgentService({
      connections: h.connections,
      grants: h.grants,
      execution: h.execution,
      requests: h.service,
      namespaceAccess: h.namespaceAccess,
      namespacePublicIds: async (_orgId, ids) => new Map(ids.map((id) => [id, `ns${id}`])),
    });
    const apiKeyActor: NamespacePrincipal = {
      kind: "api_key",
      userId: 7,
      orgId: 1,
      apiKeyId: 11,
    };
    expect(await agent.listConnections(apiKeyActor)).toEqual([
      {
        id: connection.publicId,
        name: "workflow",
        namespace_id: "ns2",
        kind: "postgres",
        parameter: "$1",
        access: "ask",
      },
    ]);

    const ask = await agent.execute(apiKeyActor, {
      connection: connection.publicId,
      sql: "update orders set amount = $1 where id = $2",
      params: [20, 1],
    });
    expect(ask).toMatchObject({ status: "pending", executed: false });
    const requestId = (ask as { request: string }).request;
    expect((await agent.requestStatus(apiKeyActor, requestId)).status).toBe("pending");
    expect(h.queryCalls.length + h.executeCalls.length).toBe(0);

    const resolved = await h.service.resolve(
      { orgId: 1, namespaceId: 2, actorId: 8 },
      requestId,
      { decision: "once" },
    );
    expect(resolved.status).toBe("completed");
    expect(h.executeCalls).toEqual([
      { sql: "update orders set amount = $1 where id = $2", params: [20, 1] },
    ]);

    const claim = await agent.requestStatus(apiKeyActor, requestId);
    expect(claim).toMatchObject({
      status: "completed",
      request: requestId,
      result: { affected: 1, rows: [], row_count: 0 },
    });
    expect((await agent.requestStatus(apiKeyActor, requestId)).status).toBe("unavailable");

    for (const event of h.events) {
      expect(() => parseEvent(event)).not.toThrow();
      expect(JSON.stringify(event.payload)).not.toContain("update orders");
      expect(JSON.stringify(event.payload)).not.toContain("SOURCE_WORKFLOW");
    }
  });
});

describe("database request service", () => {
  it("enqueues an ask execute without running SQL and emits a whitelisted event", async () => {
    const h = harness();
    await grantAsk(h);
    const sql = "update orders set amount = $1 where id = $2";
    const result = await h.service.enqueueExecute(h.keyActor(11), "conn1", sql, ["secret-token", 42]);
    expect(result).toEqual({
      status: "pending",
      request: expect.any(String),
      executed: false,
    });
    expect(h.queryCalls).toEqual([]);
    expect(h.executeCalls).toEqual([]);
    expect(h.requestRepo.rows).toHaveLength(1);
    const row = h.requestRepo.rows[0]!;
    expect(row).toMatchObject({
      publicId: result.request,
      orgId: 1,
      namespaceId: 2,
      connectionId: 5,
      apiKeyId: 11,
      requestKind: "execute",
      action: "execute",
      reason: "",
      sql,
      params: ["secret-token", 42],
      paramsText: '["secret-token",42]',
      targetHash: "SOURCE_ORDERS|public",
      status: "pending",
    });
    expect(row.expiresAt.getTime() - h.clock().getTime()).toBe(TTL_MS);

    expect(h.events).toHaveLength(1);
    const event = h.events[0]!;
    expect(event.event_type).toBe("db.request.queued");
    expect(() => parseEvent(event)).not.toThrow();
    expect(event.payload).toEqual({
      request_id: String(row.id),
      connection_id: "5",
      api_key_id: "11",
      request_kind: "execute",
    });
    expect(Object.keys(event.payload as Record<string, unknown>).sort()).toEqual([
      "api_key_id",
      "connection_id",
      "request_id",
      "request_kind",
    ]);
    const dump = JSON.stringify(event);
    expect(dump).not.toContain("secret-token");
    expect(dump).not.toContain("update orders");
  });

  it("rejects non-ask levels, invalid sql and parameter limits on execute enqueue", async () => {
    const h = harness();
    await grantAsk(h);
    await h.grants.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      apiKeyPublicId: "kp1",
      level: "write",
      actorId: 7,
    });
    await expect(
      h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1"),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });

    await grantAsk(h);
    await expect(
      h.service.enqueueExecute(h.keyActor(11), "conn1", "   "),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      h.service.enqueueExecute(h.keyActor(11), "conn1", `select ${"x".repeat(16385)}`),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      h.service.enqueueExecute(h.keyActor(11), "conn1", "select 1", [{ nested: true } as unknown]),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      h.service.enqueueExecute(
        h.keyActor(11),
        "conn1",
        "select 1",
        Array.from({ length: 257 }, () => 1),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      h.service.enqueueExecute(
        h.keyActor(11),
        "conn1",
        "select 1",
        Array.from({ length: 200 }, () => "x".repeat(100)),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(h.requestRepo.rows).toHaveLength(0);
  });

  it("enforces per-api-key and org outstanding limits", async () => {
    const h = harness();
    await grantAsk(h);
    const first = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1");
    expect(first.status).toBe("pending");
    const second = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 2");
    expect(second).toEqual({ status: "busy", executed: false });
    expect(h.requestRepo.rows).toHaveLength(1);

    const full = harness();
    await grantAsk(full);
    for (let index = 0; index < 64; index += 1) {
      const inserted = await full.requestRepo.insert({} as Trx, {
        publicId: createId(),
        orgId: 1,
        namespaceId: 2,
        connectionId: 5,
        apiKeyId: 100 + index,
        requestKind: "execute",
        action: "execute",
        reason: "",
        sql: "update orders set amount = 1",
        params: [],
        paramsText: "[]",
        targetHash: "SOURCE_ORDERS|public",
        expiresAt: new Date(full.clock().getTime() + TTL_MS),
        now: full.clock(),
      });
      expect(inserted).toBeDefined();
    }
    const limited = await full.service.enqueueExecute(
      full.keyActor(11),
      "conn1",
      "update orders set amount = 3",
    );
    expect(limited).toEqual({ status: "busy", executed: false });
    expect(full.requestRepo.rows).toHaveLength(64);
  });

  it("validates namespace read, reason, readonly sql and connection availability on access enqueue", async () => {
    const h = harness();
    h.namespaceState.denyRead = true;
    await expect(
      h.service.enqueueAccess({ orgId: 1, apiKeyId: 11 }, { namespaceId: 2, reason: "sync" }),
    ).rejects.toMatchObject({ status: 403, message: "permission_denied" });
    expect(h.readableChecks).toEqual([
      {
        principal: { kind: "api_key", userId: 0, orgId: 1, apiKeyId: 11 },
        namespaceId: 2,
      },
    ]);
    h.namespaceState.denyRead = false;
    h.readableChecks.length = 0;

    await expect(
      h.service.enqueueAccess({ orgId: 1, apiKeyId: 11 }, { namespaceId: 2, reason: "  " }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      h.service.enqueueAccess(
        { orgId: 1, apiKeyId: 11 },
        { namespaceId: 2, reason: "x".repeat(1025) },
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      h.service.enqueueAccess(
        { orgId: 1, apiKeyId: 11 },
        { namespaceId: 2, reason: "need data", sql: "delete from orders" },
      ),
    ).rejects.toMatchObject({ status: 400, message: "read_only_statement" });
    await expect(
      h.service.enqueueAccess(
        { orgId: 1, apiKeyId: 11 },
        { namespaceId: 2, reason: "need data", params: [1] },
      ),
    ).rejects.toMatchObject({ status: 400 });

    const noConnections = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 11 },
      { namespaceId: 9, reason: "need data" },
    );
    expect(noConnections).toEqual({ status: "no_connections", executed: false });
    expect(h.requestRepo.rows).toHaveLength(0);

    const created = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 11 },
      { namespaceId: 2, reason: "  report access  ", sql: "select id from orders where id = $1", params: [7] },
    );
    expect(created.status).toBe("pending");
    const row = h.requestRepo.rows[0]!;
    expect(row).toMatchObject({
      requestKind: "access",
      action: "query",
      connectionId: null,
      reason: "report access",
      sql: "select id from orders where id = $1",
      params: [7],
      paramsText: "[7]",
      targetHash: "",
      status: "pending",
    });
    expect(h.queryCalls).toEqual([]);
    expect(h.events).toHaveLength(1);
    expect(() => parseEvent(h.events[0])).not.toThrow();
    expect(h.events[0]!.payload).toEqual({
      request_id: String(row.id),
      connection_id: null,
      api_key_id: "11",
      request_kind: "access",
    });
    expect(JSON.stringify(h.events[0])).not.toContain("report access");
  });

  it("denies a pending request once and exposes the answer once", async () => {
    const h = harness();
    await grantAsk(h);
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1");
    const requestId = queued.request!;
    h.clearEvents();
    const resolved = await h.service.resolve(h.actor, requestId, { decision: "deny" });
    expect(resolved).toMatchObject({ status: "denied", resolvedBy: 7 });
    expect(h.executeCalls).toEqual([]);

    expect(h.events).toHaveLength(1);
    const event = h.events[0]!;
    expect(event.event_type).toBe("db.request.resolved");
    expect(() => parseEvent(event)).not.toThrow();
    expect(event.payload).toEqual({
      request_id: String(h.requestRepo.rows[0]!.id),
      decision: "deny",
      status: "denied",
      connection_id: "5",
      api_key_id: "11",
      actor_id: "7",
    });
    expect(Object.keys(event.payload as Record<string, unknown>).sort()).toEqual([
      "actor_id",
      "api_key_id",
      "connection_id",
      "decision",
      "request_id",
      "status",
    ]);
    const dump = JSON.stringify(event);
    expect(dump).not.toContain("update orders");
    expect(dump).not.toContain("amount");

    await expect(
      h.service.resolve(h.actor, requestId, { decision: "deny" }),
    ).rejects.toMatchObject({ status: 409, message: "database_request_conflict" });
    const first = await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId);
    expect(first).toEqual({ status: "denied", request: requestId });
    const second = await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId);
    expect(second).toEqual({ status: "unavailable", request: requestId });
  });

  it("executes an approved execute request once with exact sql/params and records the request", async () => {
    const h = harness();
    await grantAsk(h);
    const sql = "update orders set amount = $1 where id = $2";
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", sql, [99, 5]);
    const requestId = queued.request!;
    h.clearEvents();

    const resolved = await h.service.resolve(h.actor, requestId, { decision: "once" });
    expect(resolved.status).toBe("completed");
    expect(h.executeCalls).toEqual([{ sql, params: [99, 5] }]);
    expect(h.historyRepo.records).toHaveLength(1);
    expect(h.historyRepo.records[0]).toMatchObject({
      principalKind: "api_key",
      principalId: 11,
      action: "execute",
      sql,
      parameterized: true,
      success: true,
      requestPublicId: requestId,
    });

    const resolvedEvent = h.events.find((event) => event.event_type === "db.request.resolved")!;
    expect(() => parseEvent(resolvedEvent)).not.toThrow();
    expect(resolvedEvent.payload).toEqual({
      request_id: String(h.requestRepo.rows[0]!.id),
      decision: "once",
      status: "completed",
      connection_id: "5",
      api_key_id: "11",
      actor_id: "7",
    });
    expect(Object.keys(resolvedEvent.payload as Record<string, unknown>).sort()).toEqual([
      "actor_id",
      "api_key_id",
      "connection_id",
      "decision",
      "request_id",
      "status",
    ]);
    expect(JSON.stringify(resolvedEvent.payload)).not.toContain("update orders");
    expect(JSON.stringify(resolvedEvent.payload)).not.toContain("99");

    await expect(
      h.service.resolve(h.actor, requestId, { decision: "once" }),
    ).rejects.toMatchObject({ status: 409, message: "database_request_conflict" });
    expect(h.executeCalls).toHaveLength(1);

    const answer = await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId);
    expect(answer).toEqual({
      status: "completed",
      request: requestId,
      connection: { id: "conn1", name: "orders" },
      result: {
        columns: [],
        rows: [],
        truncated: false,
        row_count: 0,
        elapsed_ms: 1,
        affected: 1,
      },
    });
    expect(await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId)).toEqual({
      status: "unavailable",
      request: requestId,
    });
  });

  it("marks a failed once execute as failed without retrying", async () => {
    const h = harness();
    await grantAsk(h);
    const sql = "update fail_table set value = 1";
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", sql);
    const requestId = queued.request!;
    const resolved = await h.service.resolve(h.actor, requestId, { decision: "once" });
    expect(resolved.status).toBe("failed");
    expect(h.executeCalls).toHaveLength(1);
    expect(h.historyRepo.records[0]).toMatchObject({
      success: false,
      errorCode: "query_failed",
      requestPublicId: requestId,
    });
    const answer = await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId);
    expect(answer).toEqual({
      status: "failed",
      request: requestId,
      connection: { id: "conn1", name: "orders" },
      error_code: "query_failed",
      retry: false,
    });
    await expect(
      h.service.resolve(h.actor, requestId, { decision: "once" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(h.executeCalls).toHaveLength(1);
  });

  it("executes an approved access request once as readonly without granting a level", async () => {
    const h = harness();
    const sql = "select id from orders where id = $1";
    const queued = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 12 },
      { namespaceId: 2, reason: "one report", sql, params: [3] },
    );
    const requestId = queued.request!;
    const resolved = await h.service.resolve(h.actor, requestId, {
      decision: "once",
      connectionPublicId: "conn1",
    });
    expect(resolved.status).toBe("completed");
    expect(h.queryCalls).toEqual([{ sql, params: [3] }]);
    expect(h.executeCalls).toEqual([]);
    expect(h.historyRepo.records[0]).toMatchObject({
      principalKind: "api_key",
      principalId: 12,
      action: "query",
      requestPublicId: requestId,
      success: true,
    });
    expect(
      await h.grants.effectiveLevelForConnection(initialConnection, 12),
    ).toBe("none");
    const answer = await h.service.status({ orgId: 1, apiKeyId: 12 }, requestId);
    expect(answer).toMatchObject({
      status: "completed",
      request: requestId,
      connection: { id: "conn1", name: "orders" },
      result: { columns: ["id", "amount"], row_count: 1, elapsed_ms: 2 },
    });

    const noSql = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 13 },
      { namespaceId: 2, reason: "just access" },
    );
    await expect(
      h.service.resolve(h.actor, noSql.request!, {
        decision: "once",
        connectionPublicId: "conn1",
      }),
    ).rejects.toMatchObject({ status: 400, message: "sql_required" });
    expect(h.requestRepo.rows.find((row) => row.publicId === noSql.request)?.status).toBe(
      "pending",
    );
  });

  it("aborts once execute when the connection target hash changed", async () => {
    const h = harness();
    await grantAsk(h);
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1");
    h.setFingerprint("SOURCE_ORDERS_V2|public");
    await expect(
      h.service.resolve(h.actor, queued.request!, { decision: "once" }),
    ).rejects.toMatchObject({ status: 409, message: "database_target_changed" });
    expect(h.executeCalls).toEqual([]);
    expect(h.requestRepo.rows[0]?.status).toBe("pending");
  });

  it("grants read from no access and rejects granting read when access already exists", async () => {
    const h = harness();
    const queued = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 12 },
      { namespaceId: 2, reason: "sync orders" },
    );
    const requestId = queued.request!;
    h.clearEvents();
    const resolved = await h.service.resolve(h.actor, requestId, {
      decision: "read",
      connectionPublicId: "conn1",
    });
    expect(resolved.status).toBe("granted");
    expect(await h.grants.effectiveLevelForConnection(initialConnection, 12)).toBe("read");
    const summary = await h.grants.list(1, 2, "conn1");
    expect(summary.overrides).toContainEqual({
      apiKeyId: 12,
      apiKeyPublicId: "kp2",
      apiKeyName: "beta",
      level: "read",
    });
    expect(h.events.map((event) => event.event_type)).toEqual([
      "database.grant.changed",
      "db.request.resolved",
    ]);
    for (const event of h.events) {
      expect(() => parseEvent(event)).not.toThrow();
    }
    const resolvedEvent = h.events.find((event) => event.event_type === "db.request.resolved")!;
    expect(resolvedEvent.payload).toMatchObject({
      decision: "read",
      status: "granted",
      connection_id: null,
      api_key_id: "12",
      actor_id: "7",
    });
    const answer = await h.service.status({ orgId: 1, apiKeyId: 12 }, requestId);
    expect(answer).toEqual({
      status: "granted",
      request: requestId,
      connection: { id: "conn1", name: "orders" },
    });

    const again = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 12 },
      { namespaceId: 2, reason: "more" },
    );
    await expect(
      h.service.resolve(h.actor, again.request!, {
        decision: "read",
        connectionPublicId: "conn1",
      }),
    ).rejects.toMatchObject({ status: 409, message: "database_request_conflict" });

    await h.grants.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      apiKeyPublicId: "kp3",
      level: "none",
      actorId: 7,
    });
    const explicitNone = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 13 },
      { namespaceId: 2, reason: "from none" },
    );
    const granted = await h.service.resolve(h.actor, explicitNone.request!, {
      decision: "read",
      connectionPublicId: "conn1",
    });
    expect(granted.status).toBe("granted");
    expect(await h.grants.effectiveLevelForConnection(initialConnection, 13)).toBe("read");
  });

  it("rejects duplicate, expired, foreign and mismatched resolutions without executing", async () => {
    const h = harness();
    await grantAsk(h);
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1");
    const requestId = queued.request!;

    await expect(
      h.service.resolve({ orgId: 1, namespaceId: 3, actorId: 7 }, requestId, { decision: "deny" }),
    ).rejects.toMatchObject({ status: 404, message: "database_request_not_found" });
    await expect(
      h.service.resolve({ orgId: 2, namespaceId: 2, actorId: 7 }, requestId, { decision: "deny" }),
    ).rejects.toMatchObject({ status: 404, message: "database_request_not_found" });
    await expect(
      h.service.resolve(h.actor, "missing", { decision: "deny" }),
    ).rejects.toMatchObject({ status: 404, message: "database_request_not_found" });

    const readOnExecute = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 12 },
      { namespaceId: 2, reason: "read access" },
    );
    await expect(
      h.service.resolve(h.actor, readOnExecute.request!, { decision: "read" }),
    ).rejects.toMatchObject({ status: 400, message: "connection_id_required" });

    h.setNow(new Date(h.clock().getTime() + TTL_MS + 1));
    await expect(
      h.service.resolve(h.actor, requestId, { decision: "deny" }),
    ).rejects.toMatchObject({ status: 409, message: "database_request_conflict" });
    expect(h.executeCalls).toEqual([]);
    expect(await h.service.list(1, 2, "pending")).toEqual([]);
  });

  it("serves pending/executing as pending and converts stale executing to unknown once", async () => {
    const h = harness();
    await grantAsk(h);
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1");
    const requestId = queued.request!;

    expect(await h.service.status({ orgId: 1, apiKeyId: 12 }, requestId)).toEqual({
      status: "unavailable",
      request: requestId,
    });
    expect(await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId)).toEqual({
      status: "pending",
      request: requestId,
    });

    const row = h.requestRepo.rows[0]!;
    row.status = "executing";
    row.expiresAt = new Date(h.clock().getTime() + TTL_MS);
    expect(await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId)).toEqual({
      status: "pending",
      request: requestId,
    });

    h.advance(TTL_MS + 1);
    expect(await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId)).toEqual({
      status: "unknown",
      request: requestId,
      retry: false,
    });
    expect(await h.service.status({ orgId: 1, apiKeyId: 11 }, requestId)).toEqual({
      status: "unavailable",
      request: requestId,
    });
    expect(h.executeCalls).toEqual([]);
  });

  it("invalidates pending and unconsumed answers on grant changes but not executing requests", async () => {
    const h = harness();
    await grantAsk(h);
    const pending = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1");
    await h.grants.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      apiKeyPublicId: "kp1",
      level: "write",
      actorId: 7,
    });
    expect(h.requestRepo.rows.find((row) => row.publicId === pending.request)?.status).toBe(
      "unavailable",
    );
    expect(h.requestRepo.rows.find((row) => row.publicId === pending.request)?.answer).toBeNull();
    await expect(
      h.service.resolve(h.actor, pending.request!, { decision: "once" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(h.executeCalls).toEqual([]);

    await grantAsk(h);
    const denied = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 2");
    await h.service.resolve(h.actor, denied.request!, { decision: "deny" });
    await h.grants.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      apiKeyPublicId: "kp1",
      level: "read",
      actorId: 7,
    });
    expect(await h.service.status({ orgId: 1, apiKeyId: 11 }, denied.request!)).toEqual({
      status: "unavailable",
      request: denied.request!,
    });

    await grantAsk(h, "kp3");
    const executing = await h.service.enqueueExecute(h.keyActor(13), "conn1", "update orders set amount = 3");
    const executingRow = h.requestRepo.rows.find((row) => row.publicId === executing.request)!;
    executingRow.status = "executing";
    executingRow.expiresAt = new Date(h.clock().getTime() + TTL_MS);
    await h.grants.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      apiKeyPublicId: "kp3",
      level: "write",
      actorId: 7,
    });
    expect(executingRow.status).toBe("executing");
  });

  it("completes an access request when a matching grant override is applied", async () => {
    const h = harness();
    const queued = await h.service.enqueueAccess(
      { orgId: 1, apiKeyId: 12 },
      { namespaceId: 2, reason: "manual grant" },
    );
    const requestId = queued.request!;
    const result = await h.grants.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      apiKeyPublicId: "kp2",
      level: "read",
      requestPublicId: requestId,
      actorId: 7,
    });
    expect(result).toBe("read");
    const row = h.requestRepo.rows.find((entry) => entry.publicId === requestId)!;
    expect(row.status).toBe("granted");
    expect(row.answer).toEqual({ connection: { id: "conn1", name: "orders" } });
    const answer = await h.service.status({ orgId: 1, apiKeyId: 12 }, requestId);
    expect(answer).toEqual({
      status: "granted",
      request: requestId,
      connection: { id: "conn1", name: "orders" },
    });
  });

  it("runs cleanup on connection rotation and deletion", async () => {
    const h = harness();
    const renamed = await h.connections.update({
      orgId: 1,
      namespaceId: 2,
      publicId: "conn1",
      actorId: 7,
      values: { name: "orders renamed" },
    });
    expect(renamed.publicId).toBe("conn1");
    expect(h.cleanupCalls).toEqual([]);

    const rotated = await h.connections.update({
      orgId: 1,
      namespaceId: 2,
      publicId: "conn1",
      actorId: 7,
      values: { dsnRef: "SOURCE_ORDERS_V2" },
    });
    expect(rotated.publicId).not.toBe("conn1");
    expect(rotated.id).not.toBe(5);
    expect(h.cleanupCalls).toEqual([5]);
    expect(h.connectionRepo.rows.get("conn1")?.status).toBe("deleted");

    await h.connections.softDelete(1, 2, rotated.publicId);
    expect(h.cleanupCalls).toEqual([5, rotated.id]);
    expect(h.connectionRepo.rows.get(rotated.publicId)?.status).toBe("deleted");
  });
});

describe("namespace database request routes", () => {
  it("lists pending requests with public fields only and resolves with write and gate", async () => {
    const h = harness();
    await grantAsk(h);
    const sql = "update orders set amount = $1 where id = $2";
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", sql, ["secret", 42]);
    const requestId = queued.request!;

    const list = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/requests",
    });
    expect(list.statusCode).toBe(200);
    expect(h.authorized).toContain("read:space:2:2");
    expect(h.gateCalls).toEqual([]);
    const items = (list.json() as { items: Record<string, unknown>[] }).items;
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item).toMatchObject({
      id: requestId,
      request_kind: "execute",
      action: "execute",
      api_key: { id: "kp1", name: "alpha" },
      connection: { id: "conn1", name: "orders" },
      reason: "",
      sql,
      params_text: '["secret",42]',
      status: "pending",
      expires_at: new Date(h.clock().getTime() + TTL_MS).toISOString(),
      created_at: h.clock().toISOString(),
    });
    expect(item).not.toHaveProperty("params");
    expect(item).not.toHaveProperty("answer");
    expect(list.body).not.toContain('"params"');
    expect(list.body).not.toContain('"target_hash"');

    const denied = await h.app.inject({
      method: "POST",
      url: `/v3/namespaces/ns1/database/requests/${requestId}/resolve`,
      payload: { decision: "deny" },
    });
    expect(denied.statusCode).toBe(200);
    expect(denied.json()).toMatchObject({
      id: requestId,
      status: "denied",
      answer: {},
    });
    expect(h.authorized).toContain("write:space:2:2");
    expect(h.gateCalls).toEqual(["2:source.database"]);

    const pendingAfter = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/requests",
    });
    expect((pendingAfter.json() as { items: unknown[] }).items).toEqual([]);
    const deniedList = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/requests?status=denied",
    });
    expect((deniedList.json() as { items: { id: string }[] }).items).toEqual([
      expect.objectContaining({ id: requestId, status: "denied" }),
    ]);
  });

  it("requires the plugin gate and validates request scope and bodies", async () => {
    const h = harness();
    await grantAsk(h);
    const queued = await h.service.enqueueExecute(h.keyActor(11), "conn1", "update orders set amount = 1");
    const requestId = queued.request!;

    const invalidStatus = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/requests?status=bogus",
    });
    expect(invalidStatus.statusCode).toBe(400);

    const invalidBody = await h.app.inject({
      method: "POST",
      url: `/v3/namespaces/ns1/database/requests/${requestId}/resolve`,
      payload: { decision: "approve" },
    });
    expect(invalidBody.statusCode).toBe(400);
    expect(h.gateCalls).toEqual(["2:source.database"]);

    const foreign = await h.app.inject({
      method: "POST",
      url: `/v3/namespaces/ns2/database/requests/${requestId}/resolve`,
      payload: { decision: "deny" },
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toMatchObject({ message: "database_request_not_found" });

    const disabled = harness({ pluginEnabled: false });
    await grantAsk(disabled);
    const blockedQueued = await disabled.service.enqueueExecute(
      disabled.keyActor(11),
      "conn1",
      "update orders set amount = 2",
    );
    const blocked = await disabled.app.inject({
      method: "POST",
      url: `/v3/namespaces/ns1/database/requests/${blockedQueued.request}/resolve`,
      payload: { decision: "deny" },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ message: "plugin_disabled:source.database" });
    expect(disabled.gateCalls).toEqual(["2:source.database"]);

    const listedWhileDisabled = await disabled.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/requests",
    });
    expect(listedWhileDisabled.statusCode).toBe(200);
    expect(disabled.gateCalls).toEqual(["2:source.database"]);
  });
});
