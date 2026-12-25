import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AppError,
  createServer,
  type Db,
  type NamespacePluginGate,
  type OutboxWriter,
} from "@corekg/framework";
import { parseEvent, type EventEnvelope } from "@corekg/contracts";
import { DatabaseConnectionService } from "../src/application/connection-service.js";
import type {
  DatabaseConnectionRepository,
  DatabaseConnector,
} from "../src/application/connection-ports.js";
import { DatabaseExecutionService } from "../src/application/database-execution-service.js";
import { DatabaseHistoryService } from "../src/application/database-history-service.js";
import type {
  DatabaseHistoryRepository,
  DatabaseRecordRow,
  DatabaseRecordSummary,
  DatabaseSavedQuery,
} from "../src/application/database-history-ports.js";
import type { Trx } from "../src/application/ports.js";
import type {
  DatabaseConnection,
  DatabaseConnectionAuthorization,
} from "../src/domain/connection.js";
import { registerDatabaseRoutes } from "../src/interfaces/database.routes.js";

function harness(options: { pluginEnabled?: boolean } = {}) {
  const pluginEnabled = options.pluginEnabled ?? true;
  const rows = new Map<string, DatabaseConnection>();
  rows.set("conn1", {
    id: 5,
    publicId: "conn1",
    orgId: 1,
    namespaceId: 2,
    name: "orders",
    driver: "postgres",
    dsnRef: "SOURCE_ORDERS",
    schemaName: "public",
    allowedTables: [
      { name: "orders", primaryKey: "id", columns: ["id", "amount"], where: "amount > 0" },
    ],
    status: "active",
    lastTestOk: null,
    lastTestedAt: null,
    createdBy: 1,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
  });

  let nextId = 10;
  const authorizations = new Map<string, DatabaseConnectionAuthorization>();
  let nextAuthorizationId = 100;
  const authKey = (connectionId: number, namespaceId: number): string =>
    `${connectionId}:${namespaceId}`;
  const seedAuthorization = (connection: DatabaseConnection): void => {
    authorizations.set(authKey(connection.id, connection.namespaceId), {
      id: nextAuthorizationId++,
      publicId: `auth${connection.id}`,
      orgId: connection.orgId,
      namespaceId: connection.namespaceId,
      connectionId: connection.id,
      status: "active",
      createdBy: connection.createdBy,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    });
  };
  seedAuthorization(rows.get("conn1")!);

  const repository: DatabaseConnectionRepository = {
    list: async (namespaceId) =>
      [...rows.values()].filter((c) => c.namespaceId === namespaceId && c.status !== "deleted"),
    findById: async (_orgId, _namespaceId, id) =>
      [...rows.values()].find((c) => c.id === id && c.status !== "deleted"),
    findByPublicId: async (orgId, namespaceId, publicId) => {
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
    insert: async (_trx: Trx, input) => {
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
    update: async (_orgId, _namespaceId, id, patch) => {
      const found = [...rows.values()].find((c) => c.id === id && c.status !== "deleted");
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
    replaceIdentity: async (_trx, oldId, input) => {
      const old = [...rows.values()].find((c) => c.id === oldId);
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
      for (const [key, authorization] of authorizations) {
        if (authorization.connectionId === oldId) {
          authorizations.delete(key);
          authorizations.set(authKey(connection.id, authorization.namespaceId), {
            ...authorization,
            connectionId: connection.id,
            updatedAt: connection.updatedAt,
          });
        }
      }
      nextId += 1;
      rows.set(connection.publicId, connection);
      return connection;
    },
    softDelete: async (_orgId, _namespaceId, id) => {
      const found = [...rows.values()].find((c) => c.id === id);
      if (found !== undefined) {
        rows.set(found.publicId, { ...found, status: "deleted" });
      }
      for (const [key, authorization] of authorizations) {
        if (authorization.connectionId === id) {
          authorizations.set(key, { ...authorization, status: "revoked" });
        }
      }
    },
    insertAuthorization: async (_trx, input) => {
      const authorization: DatabaseConnectionAuthorization = {
        id: nextAuthorizationId++,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        status: "active",
        createdBy: input.createdBy,
        createdAt: new Date("2026-01-04T00:00:00.000Z"),
        updatedAt: new Date("2026-01-04T00:00:00.000Z"),
      };
      authorizations.set(authKey(input.connectionId, input.namespaceId), authorization);
      return authorization;
    },
    findAuthorization: async (orgId, namespaceId, connectionId) => {
      const found = authorizations.get(authKey(connectionId, namespaceId));
      return found !== undefined && found.orgId === orgId ? found : undefined;
    },
    listAuthorizations: async (orgId, connectionId) =>
      [...authorizations.values()].filter(
        (entry) => entry.orgId === orgId && entry.connectionId === connectionId,
      ),
    setAuthorizationStatus: async (orgId, connectionId, namespaceId, status) => {
      const key = authKey(connectionId, namespaceId);
      const found = authorizations.get(key);
      if (found === undefined || found.orgId !== orgId) {
        return undefined;
      }
      const updated: DatabaseConnectionAuthorization = {
        ...found,
        status,
        updatedAt: new Date("2026-01-05T00:00:00.000Z"),
      };
      authorizations.set(key, updated);
      return updated;
    },
    findAuthorizedById: async (orgId, namespaceId, id) => {
      const connection = [...rows.values()].find(
        (c) => c.id === id && c.orgId === orgId && c.status !== "deleted",
      );
      if (connection === undefined) return undefined;
      const authorization = authorizations.get(authKey(id, namespaceId));
      return authorization?.orgId === orgId && authorization.status === "active"
        ? connection
        : undefined;
    },
    findAuthorizedByPublicId: async (orgId, namespaceId, publicId) => {
      const connection = rows.get(publicId);
      if (
        connection === undefined ||
        connection.orgId !== orgId ||
        connection.status === "deleted"
      ) {
        return undefined;
      }
      const authorization = authorizations.get(authKey(connection.id, namespaceId));
      return authorization?.orgId === orgId && authorization.status === "active"
        ? connection
        : undefined;
    },
    listAuthorized: async (orgId, namespaceId) =>
      [...rows.values()].filter((connection) => {
        if (
          connection.orgId !== orgId ||
          connection.status !== "active"
        ) {
          return false;
        }
        const authorization = authorizations.get(authKey(connection.id, namespaceId));
        return authorization?.orgId === orgId && authorization.status === "active";
      }),
  };

  const testConfigs: unknown[] = [];
  const tableConfigs: unknown[] = [];
  const schemaTableCalls: { config: unknown; opts: { search?: string; offset?: number } }[] = [];
  const describeCalls: { config: unknown; table: string }[] = [];
  const rowArgs: { table: string; offset: number; limit: number }[] = [];
  const queryCalls: { config: unknown; sql: string; params: unknown[] }[] = [];
  const connector: DatabaseConnector = {
    async testConnection(config) {
      testConfigs.push(config);
      if ((config as { dsn_ref?: string }).dsn_ref === "SOURCE_BROKEN") {
        throw new AppError("connection_failed", 400, "connection_failed");
      }
      return {
        version: "PostgreSQL 16",
        tableCount: 1,
        tablesTruncated: false,
        elapsedMs: 3,
      };
    },
    async targetFingerprint(config) {
      const value = config as { dsn_ref?: string; schema?: string };
      return `${value.dsn_ref ?? ""}|${value.schema ?? ""}`;
    },
    async suggestName() {
      return "suggested";
    },
    async listSchemaTables(config, opts = {}) {
      schemaTableCalls.push({ config, opts });
      tableConfigs.push(config);
      return {
        items: [{ name: "customers" }, { name: "orders" }],
        truncated: false,
        offset: opts.offset ?? 0,
      };
    },
    async describeTable(config, table) {
      describeCalls.push({ config, table });
      return [{ name: "id", dataType: "integer", nullable: false, primaryKey: true }];
    },
    listTables: (config) => {
      tableConfigs.push(config);
      return [{ name: "orders", primaryKey: "id", columns: ["id", "amount"] }];
    },
    readRows: async (config, table, offset, limit) => {
      tableConfigs.push(config);
      rowArgs.push({ table, offset, limit });
      return { columns: ["id", "amount"], rows: [[String(offset + 1), "10"]] };
    },
    async queryReadonly(config, sql, params = []) {
      queryCalls.push({ config, sql, params });
      if (sql.toLowerCase().includes("drop")) {
        throw new AppError("query_failed", 400, "query_failed");
      }
      return {
        columns: ["id", "amount"],
        rows: [["1", null], ["2", "20"]],
        truncated: false,
        rowCount: 2,
        elapsedMs: 2,
      };
    },
  };

  const events: EventEnvelope[] = [];
  const outbox: OutboxWriter = {
    append: async (_trx, event) => {
      events.push(event);
    },
  };
  const db = {
    transaction: () => ({
      execute: async <T>(fn: (trx: Trx) => Promise<T>): Promise<T> => fn(fakeTrx as unknown as Trx),
    }),
  } as unknown as Db;

  const authorized: string[] = [];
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

  const service = new DatabaseConnectionService({ db, repository, connector, outbox });
  const historyRepository = fakeHistoryRepository();
  const history = new DatabaseHistoryService({
    db,
    repository: historyRepository,
    connections: service,
    connector,
  });
  const execution = new DatabaseExecutionService({
    db,
    connections: service,
    connector,
    history,
    outbox,
  });
  const app = createServer({
    service: "database-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerDatabaseRoutes(app, {
    connections: service,
    execution,
    history,
    authenticator: {
      authenticate: async () => {},
      principalOf: () => ({ kind: "user", userId: 7, orgId: 1 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) =>
        publicIds[0] === "ns1" ? [2] : publicIds[0] === "ns2" ? [3] : [],
      publicIds: async (_orgId, ids) =>
        new Map(
          ids.map((id) => [id, id === 2 ? "ns1" : id === 3 ? "ns2" : `ns${id}`]),
        ),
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
  return {
    app,
    rows,
    events,
    authorized,
    gateCalls,
    testConfigs,
    tableConfigs,
    rowArgs,
    queryCalls,
    records: historyRepository.records,
    saved: historyRepository.saved,
    execution,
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
    const { result, status: _status, ...rest } = row;
    void result;
    void _status;
    return { ...rest, hasResult: row.result !== null };
  };
  return {
    records,
    saved,
    async insertRecord(_trx, input) {
      const row: DatabaseRecordRow = {
        id: nextId,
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
        hasResult: input.result !== undefined && input.result !== null,
        createdAt: now,
        result: input.result ?? null,
        status: "active",
      };
      nextId += 1;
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
        id: nextSavedId,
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
      nextSavedId += 1;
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
const baseCreate = () => ({
  name: "items",
  driver: "mysql",
  dsn_ref: "SOURCE_ITEMS",
  schema_name: "app",
  allowed_tables: [{ name: "items", primary_key: "id", columns: ["id", "qty"] }],
});

describe("namespace database connection routes", () => {
  it("lists connections as snake_case DTOs with space read authorization", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          id: "conn1",
          namespace_id: "ns1",
          name: "orders",
          driver: "postgres",
          dsn_ref: "SOURCE_ORDERS",
          schema_name: "public",
          allowed_tables: [
            {
              name: "orders",
              primary_key: "id",
              columns: ["id", "amount"],
              where: "amount > 0",
            },
          ],
          status: "active",
          last_test_ok: null,
          last_tested_at: null,
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-02T00:00:00.000Z",
        },
      ],
    });
    expect(h.authorized).toContain("read:space:2:2");
    expect(h.gateCalls).toEqual([]);
  });

  it("returns 404 for unknown namespaces, foreign connections and misses", async () => {
    const h = harness();
    expect(
      (await h.app.inject({ method: "GET", url: "/v3/namespaces/nope/database/connections" }))
        .statusCode,
    ).toBe(404);
    expect(
      (await h.app.inject({ method: "GET", url: "/v3/namespaces/ns2/database/connections/conn1" }))
        .statusCode,
    ).toBe(404);
    const miss = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/otherNsConnId",
    });
    expect(miss.statusCode).toBe(404);
    expect(miss.json()).toMatchObject({ message: "database_connection_not_found" });
  });

  it("creates a connection (201) mapping snake_case in/out", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections",
      payload: baseCreate(),
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      id: expect.any(String),
      namespace_id: "ns1",
      name: "items",
      driver: "mysql",
      dsn_ref: "SOURCE_ITEMS",
      schema_name: "app",
      allowed_tables: [{ name: "items", primary_key: "id", columns: ["id", "qty"] }],
      status: "active",
    });
    const stored = [...h.rows.values()].find((c) => c.name === "items");
    expect(stored?.allowedTables).toEqual([{ name: "items", primaryKey: "id", columns: ["id", "qty"] }]);
    expect(stored?.allowedTables[0]).not.toHaveProperty("where");
    expect(stored?.lastTestOk).toBe(true);
    expect(stored?.lastTestedAt).toBeInstanceOf(Date);
    expect(body.last_test_ok).toBe(true);
    expect(body.last_tested_at).toEqual(expect.any(String));
    expect(h.authorized).toContain("write:space:2:2");
    expect(h.gateCalls).toEqual(["2:source.database"]);

    const suggested = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections",
      payload: { ...baseCreate(), name: undefined, allowed_tables: [] },
    });
    expect(suggested.statusCode).toBe(201);
    expect(suggested.json()).toMatchObject({ name: "suggested", allowed_tables: [] });
  });

  it("accepts keyless tables and configured key columns in connections", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections",
      payload: {
        ...baseCreate(),
        allowed_tables: [
          { name: "v_orders", columns: ["tenant", "amount"] },
          { name: "v_keyed", key_columns: ["tenant", "code"], columns: ["tenant", "code", "amount"] },
        ],
      },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      allowed_tables: [
        { name: "v_orders", columns: ["tenant", "amount"] },
        { name: "v_keyed", key_columns: ["tenant", "code"], columns: ["tenant", "code", "amount"] },
      ],
    });
    const stored = [...h.rows.values()].find((c) => c.name === "items");
    expect(stored?.allowedTables).toEqual([
      { name: "v_orders", columns: ["tenant", "amount"] },
      { name: "v_keyed", keyColumns: ["tenant", "code"], columns: ["tenant", "code", "amount"] },
    ]);

    const missing = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections",
      payload: {
        ...baseCreate(),
        allowed_tables: [{ name: "v_bad", key_columns: ["missing"], columns: ["id"] }],
      },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ message: "table_0_key_columns_must_be_listed" });
  });

  it("rejects invalid create bodies and blocked plugin writes", async () => {
    const h = harness();
    expect(
      (
        await h.app.inject({
          method: "POST",
          url: "/v3/namespaces/ns1/database/connections",
          payload: { ...baseCreate(), name: "" },
        })
      ).statusCode,
    ).toBe(400);
    const off = harness({ pluginEnabled: false });
    const blocked = await off.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections",
      payload: baseCreate(),
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ message: "plugin_disabled:source.database" });
    expect(off.authorized).toContain("write:space:2:2");
  });

  it("patches mutable fields only and refuses driver changes", async () => {
    const h = harness();
    const patched = await h.app.inject({
      method: "PATCH",
      url: "/v3/namespaces/ns1/database/connections/conn1",
      payload: {
        name: "renamed",
        allowed_tables: [{ name: "orders", primary_key: "id", columns: ["id"], where: "id > 0" }],
      },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({
      name: "renamed",
      dsn_ref: "SOURCE_ORDERS",
      allowed_tables: [
        { name: "orders", primary_key: "id", columns: ["id"], where: "id > 0" },
      ],
    });
    const withDriver = await h.app.inject({
      method: "PATCH",
      url: "/v3/namespaces/ns1/database/connections/conn1",
      payload: { driver: "mysql" },
    });
    expect(withDriver.statusCode).toBe(400);
    const blocked = harness({ pluginEnabled: false });
    expect(
      (
        await blocked.app.inject({
          method: "PATCH",
          url: "/v3/namespaces/ns1/database/connections/conn1",
          payload: { name: "x" },
        })
      ).statusCode,
    ).toBe(409);
  });

  it("soft-deletes (204) gated on write and plugin", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "DELETE",
      url: "/v3/namespaces/ns1/database/connections/conn1",
    });
    expect(response.statusCode).toBe(204);
    expect(
      (await h.app.inject({ method: "GET", url: "/v3/namespaces/ns1/database/connections/conn1" }))
        .statusCode,
    ).toBe(404);
    const blocked = harness({ pluginEnabled: false });
    expect(
      (
        await blocked.app.inject({
          method: "DELETE",
          url: "/v3/namespaces/ns1/database/connections/conn1",
        })
      ).statusCode,
    ).toBe(409);
  });

  it("tests a connection and reports only stable codes", async () => {
    const h = harness();
    const good = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/test",
    });
    expect(good.statusCode).toBe(200);
    expect(good.json()).toEqual({
      connection_status: "valid",
      failure_reason: "",
      version: "PostgreSQL 16",
      table_count: 1,
      tables_truncated: false,
      elapsed_ms: 3,
    });
    expect(h.testConfigs.at(-1)).toEqual({
      dsn_ref: "SOURCE_ORDERS",
      schema: "public",
      tables: [{ name: "orders", primary_key: "id", columns: ["id", "amount"], where: "amount > 0" }],
    });

    const broken = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections",
      payload: { ...baseCreate(), name: "broken2", dsn_ref: "SOURCE_BROKEN" },
    });
    expect(broken.statusCode).toBe(400);
    expect(broken.json()).toMatchObject({ message: "connection_failed" });

    const stored = h.rows.get("conn1")!;
    h.rows.set("conn1", { ...stored, dsnRef: "SOURCE_BROKEN" });
    const bad = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/test",
    });
    expect(bad.json()).toMatchObject({
      connection_status: "invalid",
      failure_reason: "connection_failed",
      version: "",
      table_count: 0,
      tables_truncated: false,
      elapsed_ms: expect.any(Number),
    });
    expect(h.rows.get("conn1")?.lastTestOk).toBe(false);

    const blocked = harness({ pluginEnabled: false });
    expect(
      (
        await blocked.app.inject({
          method: "POST",
          url: "/v3/namespaces/ns1/database/connections/conn1/test",
        })
      ).statusCode,
    ).toBe(409);
  });

  it("tests unsaved drafts with write and plugin gate but never persists", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/test",
      payload: {
        driver: "postgres",
        dsn_ref: "SOURCE_DRAFT",
        schema_name: "public",
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      connection_status: "valid",
      failure_reason: "",
      version: "PostgreSQL 16",
      table_count: 1,
      tables_truncated: false,
      elapsed_ms: 3,
    });
    expect(h.testConfigs.at(-1)).toEqual({
      dsn_ref: "SOURCE_DRAFT",
      schema: "public",
      tables: [],
    });
    expect(h.rows.size).toBe(1);
    expect(h.authorized).toContain("write:space:2:2");
    expect(h.gateCalls).toEqual(["2:source.database"]);

    const blocked = harness({ pluginEnabled: false });
    expect(
      (
        await blocked.app.inject({
          method: "POST",
          url: "/v3/namespaces/ns1/database/connections/test",
          payload: { driver: "postgres", dsn_ref: "SOURCE_DRAFT" },
        })
      ).statusCode,
    ).toBe(409);
    const invalid = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/test",
      payload: { driver: "oracle", dsn_ref: "SOURCE_DRAFT" },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("patches target changes by rotating identity", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "PATCH",
      url: "/v3/namespaces/ns1/database/connections/conn1",
      payload: { schema_name: "app", allowed_tables: [] },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { id: string; schema_name: string; allowed_tables: unknown[] };
    expect(body.id).not.toBe("conn1");
    expect(body.schema_name).toBe("app");
    expect(body.allowed_tables).toEqual([]);
    expect(h.rows.get("conn1")?.status).toBe("deleted");
    expect(h.rows.get(body.id)?.status).toBe("active");
  });

  it("browses real schema tables, columns and rows without a plugin check", async () => {
    const h = harness({ pluginEnabled: false });
    const tables = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/tables?search=or&offset=2",
    });
    expect(tables.statusCode).toBe(200);
    expect(tables.json()).toEqual({
      items: [{ name: "orders" }],
      truncated: false,
      offset: 2,
    });
    expect(h.tableConfigs.at(-1)).toEqual({
      dsn_ref: "SOURCE_ORDERS",
      schema: "public",
      tables: [
        { name: "orders", primary_key: "id", columns: ["id", "amount"], where: "amount > 0" },
      ],
    });
    const defaultTables = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/tables",
    });
    expect(defaultTables.json()).toMatchObject({ offset: 0, truncated: false });

    const columns = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/tables/orders/columns",
    });
    expect(columns.statusCode).toBe(200);
    expect(columns.json()).toEqual({
      items: [{ name: "id", data_type: "integer", nullable: false, primary_key: true }],
    });

    const rows = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/tables/orders/rows?offset=2&limit=5",
    });
    expect(rows.statusCode).toBe(200);
    expect(rows.json()).toEqual({
      columns: ["id", "amount"],
      rows: [["3", "10"]],
      offset: 2,
      limit: 5,
    });
    expect(h.rowArgs.at(-1)).toEqual({ table: "orders", offset: 2, limit: 5 });
    expect(h.gateCalls).toEqual([]);
    const defaults = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/tables/orders/rows",
    });
    expect(defaults.json()).toMatchObject({ offset: 0, limit: 100 });
    expect(
      (
        await h.app.inject({
          method: "GET",
          url: "/v3/namespaces/ns1/database/connections/conn1/tables/orders/rows?limit=201",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await h.app.inject({
          method: "GET",
          url: "/v3/namespaces/ns1/database/connections/conn1/tables/orders/rows?offset=-1",
        })
      ).statusCode,
    ).toBe(400);
  });

  it("runs readonly queries with audit even when the plugin is disabled", async () => {
    const h = harness({ pluginEnabled: false });
    const sqlText = "select id, amount from orders";
    const response = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/query",
      payload: { sql: sqlText, params: [1, 2] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      columns: ["id", "amount"],
      rows: [
        ["1", null],
        ["2", "20"],
      ],
      truncated: false,
      row_count: 2,
      elapsed_ms: expect.any(Number),
    });
    expect(h.gateCalls).toEqual([]);
    expect(h.queryCalls[0]?.params).toEqual([1, 2]);
    expect(h.queryCalls[0]?.config).toEqual({
      dsn_ref: "SOURCE_ORDERS",
      schema: "public",
      tables: [
        { name: "orders", primary_key: "id", columns: ["id", "amount"], where: "amount > 0" },
      ],
    });

    expect(h.events).toHaveLength(1);
    const event = h.events[0]!;
    expect(() => parseEvent(event)).not.toThrow();
    expect(event.event_type).toBe("db.query.executed");
    expect(event.event_version).toBe(1);
    expect(event.aggregate_type).toBe("database_connection");
    expect(event.aggregate_id).toBe("5");
    expect(event.aggregate_version).toBe(1);
    expect(event.org_id).toBe("1");
    expect(event.namespace_id).toBe("2");
    expect(event.event_id).not.toBe("");
    expect(event.trace_id).not.toBe("");
    expect(Number.isNaN(Date.parse(event.occurred_at))).toBe(false);

    const payload = event.payload as Record<string, unknown>;
    expect(Object.keys(payload).toSorted()).toEqual([
      "action",
      "actor_id",
      "connection_id",
      "elapsed_ms",
      "error_code",
      "principal_kind",
      "row_count",
      "sql_sha256",
      "success",
      "truncated",
    ]);
    expect(payload).toEqual({
      connection_id: "5",
      actor_id: "7",
      row_count: 2,
      elapsed_ms: expect.any(Number),
      sql_sha256: createHash("sha256").update(sqlText).digest("hex"),
      truncated: false,
      principal_kind: "user",
      action: "query",
      success: true,
      error_code: null,
    });
    expect(Number.isInteger(payload.elapsed_ms)).toBe(true);
    expect(Number(payload.elapsed_ms)).toBeGreaterThanOrEqual(0);
    const dump = JSON.stringify(event);
    expect(dump).not.toContain(sqlText);
    expect(dump).not.toContain("SOURCE_ORDERS");
    expect(dump).not.toContain("rows");
  });

  it("records failed queries without leaking SQL in the response or event", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/query",
      payload: { sql: "DROP TABLE orders", params: ["secret"] },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "query_failed" });
    expect(response.body).not.toContain("DROP TABLE");
    expect(h.records).toHaveLength(1);
    expect(h.records[0]).toMatchObject({
      action: "query",
      success: false,
      errorCode: "query_failed",
      parameterized: true,
      rowCount: 0,
      sqlComplete: true,
    });
    expect(h.events).toHaveLength(1);
    const event = h.events[0]!;
    expect(() => parseEvent(event)).not.toThrow();
    expect(event.payload).toMatchObject({
      success: false,
      error_code: "query_failed",
      principal_kind: "user",
      action: "query",
      row_count: 0,
    });
    const dump = JSON.stringify(event);
    expect(dump).not.toContain("DROP TABLE");
    expect(dump).not.toContain("secret");
    expect(dump).not.toContain("SOURCE_ORDERS");
  });

  it("rejects malformed query bodies", async () => {
    const h = harness();
    const missing = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/query",
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ message: "invalid_request" });
    const badParams = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/query",
      payload: { sql: "select 1", params: "x" },
    });
    expect(badParams.statusCode).toBe(400);
    expect(h.records).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("does not expose write execution", async () => {
    const h = harness();
    const response = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/execute",
      payload: { sql: "update orders set amount = $1 where id = $2", params: [30, 1] },
    });
    expect(response.statusCode).toBe(404);
    expect(h.records).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("serves history, snapshots and saved queries with read/write gates", async () => {
    const h = harness();
    await h.execution.query(
      {
        orgId: 1,
        namespaceId: 2,
        principalKind: "api_key",
        principalId: 11,
        actorId: 0,
      },
      "conn1",
      "select id, amount from orders",
      [],
    );
    const recordId = h.records[0]!.publicId;
    const history = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/history?limit=10",
    });
    expect(history.statusCode).toBe(200);
    expect(history.json()).toEqual({
      items: [
        {
          id: recordId,
          connection_id: "conn1",
          principal_kind: "api_key",
          principal_id: "11",
          action: "query",
          sql: "select id, amount from orders",
          sql_complete: true,
          parameterized: false,
          sql_sha256: createHash("sha256")
            .update("select id, amount from orders")
            .digest("hex"),
          success: true,
          error_code: null,
          row_count: 2,
          affected_rows: null,
          elapsed_ms: expect.any(Number),
          truncated: false,
          has_result: true,
          created_at: expect.any(String),
        },
      ],
    });
    const snapshot = await h.app.inject({
      method: "GET",
      url: `/v3/namespaces/ns1/database/records/${recordId}/result`,
    });
    expect(snapshot.statusCode).toBe(200);
    expect(snapshot.json()).toEqual({
      record_id: recordId,
      columns: ["id", "amount"],
      rows: [
        ["1", null],
        ["2", "20"],
      ],
      truncated: false,
      row_count: 2,
      elapsed_ms: expect.any(Number),
    });
    expect(
      (
        await h.app.inject({
          method: "GET",
          url: `/v3/namespaces/ns2/database/records/${recordId}/result`,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await h.app.inject({
          method: "GET",
          url: "/v3/namespaces/ns1/database/connections/conn1/history?limit=101",
        })
      ).statusCode,
    ).toBe(400);

    const payload = { sql: "select id from orders" };
    const saved = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/saved-queries",
      payload,
    });
    expect(saved.statusCode).toBe(201);
    const savedBody = saved.json() as Record<string, unknown>;
    expect(savedBody).toMatchObject({
      id: expect.any(String),
      connection_id: "conn1",
      sql: payload.sql,
      sql_sha256: createHash("sha256").update(payload.sql).digest("hex"),
    });
    const duplicate = await h.app.inject({
      method: "POST",
      url: "/v3/namespaces/ns1/database/connections/conn1/saved-queries",
      payload,
    });
    expect(duplicate.statusCode).toBe(201);
    expect(duplicate.json()).toMatchObject({ id: savedBody.id });
    const listed = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/saved-queries",
    });
    expect(listed.statusCode).toBe(200);
    expect((listed.json() as { items: unknown[] }).items).toHaveLength(1);
    expect(h.gateCalls).toEqual(["2:source.database", "2:source.database"]);
    const removed = await h.app.inject({
      method: "DELETE",
      url: `/v3/namespaces/ns1/database/connections/conn1/saved-queries/${String(savedBody.id)}`,
    });
    expect(removed.statusCode).toBe(204);
    const after = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/saved-queries",
    });
    expect((after.json() as { items: unknown[] }).items).toEqual([]);

    const off = harness({ pluginEnabled: false });
    expect(
      (
        await off.app.inject({
          method: "GET",
          url: "/v3/namespaces/ns1/database/connections/conn1/saved-queries",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await off.app.inject({
          method: "POST",
          url: "/v3/namespaces/ns1/database/connections/conn1/saved-queries",
          payload,
        })
      ).statusCode,
    ).toBe(409);
  });

  it("manages connection authorizations for the owner namespace only", async () => {
    const h = harness();
    const listUrl = "/v3/namespaces/ns1/database/connections/conn1/authorizations";
    const grantUrl = "/v3/namespaces/ns1/database/connections/conn1/authorizations";
    const ns2RuntimeUrl = "/v3/namespaces/ns2/database/connections/conn1/tables";

    const initial = await h.app.inject({ method: "GET", url: listUrl });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({
      items: [
        {
          id: expect.any(String),
          connection_id: "conn1",
          namespace_id: "ns1",
          status: "active",
        },
      ],
    });
    expect(h.gateCalls).toEqual([]);

    expect((await h.app.inject({ method: "GET", url: ns2RuntimeUrl })).statusCode).toBe(404);

    const granted = await h.app.inject({
      method: "POST",
      url: grantUrl,
      payload: { namespace_id: "ns2" },
    });
    expect(granted.statusCode).toBe(201);
    expect(granted.json()).toMatchObject({
      id: expect.any(String),
      connection_id: "conn1",
      namespace_id: "ns2",
      status: "active",
    });
    expect((await h.app.inject({ method: "GET", url: ns2RuntimeUrl })).statusCode).toBe(200);

    // Authorized namespaces still cannot manage the owner's connection.
    const foreignManage = await h.app.inject({
      method: "PATCH",
      url: "/v3/namespaces/ns2/database/connections/conn1/authorizations/ns2",
      payload: { status: "disabled" },
    });
    expect(foreignManage.statusCode).toBe(404);

    const disabled = await h.app.inject({
      method: "PATCH",
      url: "/v3/namespaces/ns1/database/connections/conn1/authorizations/ns2",
      payload: { status: "disabled" },
    });
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json()).toMatchObject({ namespace_id: "ns2", status: "disabled" });
    expect((await h.app.inject({ method: "GET", url: ns2RuntimeUrl })).statusCode).toBe(404);

    const active = await h.app.inject({
      method: "PATCH",
      url: "/v3/namespaces/ns1/database/connections/conn1/authorizations/ns2",
      payload: { status: "active" },
    });
    expect(active.statusCode).toBe(200);
    expect(active.json()).toMatchObject({ namespace_id: "ns2", status: "active" });
    expect((await h.app.inject({ method: "GET", url: ns2RuntimeUrl })).statusCode).toBe(200);

    const revoked = await h.app.inject({
      method: "DELETE",
      url: "/v3/namespaces/ns1/database/connections/conn1/authorizations/ns2",
    });
    expect(revoked.statusCode).toBe(204);
    expect((await h.app.inject({ method: "GET", url: ns2RuntimeUrl })).statusCode).toBe(404);

    const listed = await h.app.inject({ method: "GET", url: listUrl });
    expect(listed.json()).toMatchObject({
      items: [
        { namespace_id: "ns1", status: "active" },
        { namespace_id: "ns2", status: "revoked" },
      ],
    });

    expect(
      (
        await h.app.inject({
          method: "POST",
          url: grantUrl,
          payload: { namespace_id: "missing" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await h.app.inject({
          method: "POST",
          url: grantUrl,
          payload: {},
        })
      ).statusCode,
    ).toBe(400);

    const off = harness({ pluginEnabled: false });
    expect(
      (
        await off.app.inject({
          method: "POST",
          url: grantUrl,
          payload: { namespace_id: "ns2" },
        })
      ).statusCode,
    ).toBe(409);
    expect((await off.app.inject({ method: "GET", url: listUrl })).statusCode).toBe(200);
  });
});
