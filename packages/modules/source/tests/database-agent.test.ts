import {
  AppError,
  createServer,
  type NamespacePluginGate,
  type ServerConfig,
} from "@corekg/framework";
import { describe, expect, it } from "vitest";
import { DatabaseAgentService } from "../src/application/database-agent-service.js";
import type { DatabaseConnectionService } from "../src/application/connection-service.js";
import type { DatabaseExecutionService } from "../src/application/database-execution-service.js";
import type { NamespaceAccess, NamespacePrincipal } from "../src/application/namespace-access.js";
import type { DatabaseConnection } from "../src/domain/connection.js";
import { registerDatabaseAgentRoutes } from "../src/interfaces/database-agent.routes.js";
import type { SourcePrincipal } from "../src/interfaces/source.routes.js";

const API_KEY_ACTOR: NamespacePrincipal = {
  kind: "api_key",
  apiKeyId: 11,
  userId: 7,
  orgId: 1,
};

function connectionOf(
  id: number,
  publicId: string,
  namespaceId: number,
  name: string,
  driver: DatabaseConnection["driver"],
  status: DatabaseConnection["status"] = "active",
): DatabaseConnection {
  return {
    id,
    publicId,
    orgId: 1,
    namespaceId,
    name,
    driver,
    dsnRef: `SOURCE_${publicId.toUpperCase()}`,
    schemaName: "public",
    allowedTables: [],
    status,
    lastTestOk: null,
    lastTestedAt: null,
    createdBy: 1,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
  };
}

function harness(
  options: {
    principal?: SourcePrincipal;
    pluginEnabled?: boolean;
    readable?: number[];
  } = {},
) {
  const connections: DatabaseConnection[] = [
    connectionOf(5, "conn1", 2, "orders", "postgres"),
    connectionOf(6, "conn2", 2, "shared", "mysql"),
    connectionOf(7, "conn3", 2, "shared", "mariadb"),
    connectionOf(8, "conn4", 3, "reports", "postgres"),
    connectionOf(10, "conn6", 2, "disabled", "postgres", "disabled"),
  ];
  const readable = options.readable ?? [2];
  const state = {
    readable,
    pluginEnabled: options.pluginEnabled ?? true,
    principal: options.principal ?? {
      kind: "api_key",
      apiKeyId: 11,
      userId: 7,
      orgId: 1,
    },
  };

  const connectionCalls: Array<{ orgId: number; namespaceId: number }> = [];
  const connectionService = {
    async listAuthorized(orgId: number, namespaceId: number) {
      connectionCalls.push({ orgId, namespaceId });
      return connections.filter(
        (entry) => entry.orgId === orgId && entry.namespaceId === namespaceId,
      );
    },
  } as unknown as Pick<DatabaseConnectionService, "listAuthorized">;

  const executionCalls: Record<string, unknown[]> = {
    describeTables: [],
    describeColumns: [],
    query: [],
  };
  const executionService = {
    async describeTables(actor: unknown, connectionId: string, opts: unknown) {
      executionCalls.describeTables!.push({ actor, connectionId, opts });
      return {
        items: [{ name: "orders" }],
        truncated: true,
        offset: (opts as { offset?: number }).offset ?? 0,
      };
    },
    async describeColumns(actor: unknown, connectionId: string, table: string) {
      executionCalls.describeColumns!.push({ actor, connectionId, table });
      return [{ name: "id", dataType: "integer", nullable: false, primaryKey: true }];
    },
    async query(actor: unknown, connectionId: string, sql: string, params: unknown) {
      executionCalls.query!.push({ actor, connectionId, sql, params });
      return {
        columns: ["id", "amount"],
        rows: [["1", null]],
        truncated: false,
        rowCount: 1,
        elapsedMs: 3,
      };
    },
  } as unknown as Pick<DatabaseExecutionService, "describeTables" | "describeColumns" | "query">;

  const readableChecks: NamespacePrincipal[] = [];
  const namespaceAccess: NamespaceAccess = {
    async requireRead(principal, namespaceId) {
      readableChecks.push(principal);
      if (!state.readable.includes(namespaceId)) {
        throw new AppError("permission_denied", 403, "permission_denied");
      }
    },
    async listReadableNamespaceIds() {
      return state.readable;
    },
  };
  const publicIds = new Map([
    [2, "ns1"],
    [3, "ns2"],
  ]);
  const agent = new DatabaseAgentService({
    connections: connectionService,
    execution: executionService,
    namespaceAccess,
    namespacePublicIds: async (_orgId, ids) =>
      new Map(ids.flatMap((id) => (publicIds.has(id) ? [[id, publicIds.get(id)!]] : []))),
  });

  const authorized: string[] = [];
  const gateCalls: string[] = [];
  const gate: NamespacePluginGate = {
    isEnabled: async () => state.pluginEnabled,
    isAnyEnabled: async () => state.pluginEnabled,
    async requireEnabled(namespaceId, key) {
      gateCalls.push(`${namespaceId}:${key}`);
      if (!state.pluginEnabled) {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      }
    },
  };
  const app = createServer({
    service: "database-agent-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  } satisfies ServerConfig);
  registerDatabaseAgentRoutes(app, {
    agent,
    authenticator: {
      authenticate: async () => {},
      principalOf: () => state.principal,
    },
    spaces: {
      resolve: async (_orgId, requested) =>
        requested.map((publicId) => {
          for (const [id, value] of publicIds) {
            if (value === publicId) return id;
          }
          throw new AppError("not_found", 404, "namespace_not_found");
        }),
      publicIds: async (_orgId, ids) =>
        new Map(ids.flatMap((id) => (publicIds.has(id) ? [[id, publicIds.get(id)!]] : []))),
    },
    authorizer: {
      async require(input) {
        authorized.push(
          `${input.action}:${input.resourceType}:${input.resourceId}:${input.namespaceId}`,
        );
        if (!state.readable.includes(input.namespaceId ?? -1)) {
          throw new AppError("permission_denied", 403, "permission_denied");
        }
      },
    },
    namespaceAccess,
    gate,
  });

  return {
    app,
    agent,
    connectionCalls,
    readableChecks,
    authorized,
    gateCalls,
    executionCalls,
  };
}

describe("database agent service", () => {
  it("lists active connections across readable namespaces", async () => {
    const h = harness();
    const items = await h.agent.listConnections(API_KEY_ACTOR);
    expect(items).toEqual([
      {
        id: "conn1",
        name: "orders",
        namespace_id: "ns1",
        kind: "postgres",
        parameter: "$1",
      },
      {
        id: "conn2",
        name: "shared",
        namespace_id: "ns1",
        kind: "mysql",
        parameter: "?",
      },
      {
        id: "conn3",
        name: "shared",
        namespace_id: "ns1",
        kind: "mariadb",
        parameter: "?",
      },
    ]);
    expect(await h.agent.listConnections(API_KEY_ACTOR, 2)).toEqual(items);
    expect(h.connectionCalls).not.toContainEqual({ orgId: 1, namespaceId: 3 });
  });

  it("denies operations when the API key cannot read the namespace", async () => {
    const h = harness({ readable: [] });
    await expect(h.agent.listConnections(API_KEY_ACTOR, 2)).rejects.toMatchObject({
      status: 403,
      message: "permission_denied",
    });
    await expect(
      h.agent.query(API_KEY_ACTOR, { connection: "conn1", sql: "select 1" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("resolves connections by public id or unique active name and rejects ambiguous names", async () => {
    const h = harness();
    expect((await h.agent.resolveConnection(API_KEY_ACTOR, { connection: "conn1" })).id).toBe(5);
    expect((await h.agent.resolveConnection(API_KEY_ACTOR, { connection: "orders" })).id).toBe(5);
    await expect(
      h.agent.resolveConnection(API_KEY_ACTOR, { connection: "shared" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.resolveConnection(API_KEY_ACTOR, { connection: "disabled" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.resolveConnection(API_KEY_ACTOR, { connection: "reports" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
  });

  it("describes tables/columns and runs readonly queries as the API key", async () => {
    const h = harness();
    const tables = await h.agent.describe(API_KEY_ACTOR, {
      namespaceId: 2,
      connection: "orders",
      search: "ord",
      offset: 4,
    });
    expect(tables).toEqual({ items: [{ name: "orders" }], truncated: true, offset: 4 });
    expect(h.executionCalls.describeTables).toHaveLength(1);
    expect(h.executionCalls.describeTables![0]).toMatchObject({
      actor: {
        orgId: 1,
        namespaceId: 2,
        principalKind: "api_key",
        principalId: 11,
        actorId: 7,
      },
      connectionId: "conn1",
      opts: { search: "ord", offset: 4 },
    });

    const columns = await h.agent.describe(API_KEY_ACTOR, {
      connection: "conn1",
      table: "orders",
    });
    expect(columns).toEqual({
      items: [{ name: "id", data_type: "integer", nullable: false, primary_key: true }],
    });
    await expect(
      h.agent.describe(API_KEY_ACTOR, { connection: "conn1", table: "  " }),
    ).rejects.toMatchObject({ status: 400, message: "invalid_request" });

    const query = await h.agent.query(API_KEY_ACTOR, {
      connection: "orders",
      sql: "select id, amount from orders where amount > $1",
      params: [10],
    });
    expect(query).toEqual({
      columns: ["id", "amount"],
      rows: [["1", null]],
      truncated: false,
      row_count: 1,
      elapsed_ms: 3,
    });
    expect(h.executionCalls.query).toHaveLength(1);
  });
});

describe("database agent routes", () => {
  it("routes list/describe/query for API keys", async () => {
    const h = harness();
    const list = await h.app.inject({
      method: "GET",
      url: "/v3/database/connections?namespace_id=ns1",
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({
      items: [
        {
          id: "conn1",
          name: "orders",
          namespace_id: "ns1",
          kind: "postgres",
          parameter: "$1",
        },
        {
          id: "conn2",
          name: "shared",
          namespace_id: "ns1",
          kind: "mysql",
          parameter: "?",
        },
        {
          id: "conn3",
          name: "shared",
          namespace_id: "ns1",
          kind: "mariadb",
          parameter: "?",
        },
      ],
    });
    expect(h.gateCalls).toContain("2:source.database");
    expect(h.authorized).toContain("read:space:2:2");

    const described = await h.app.inject({
      method: "POST",
      url: "/v3/database/describe",
      payload: { namespace_id: "ns1", connection: "orders", table: "orders" },
    });
    expect(described.statusCode).toBe(200);
    expect(described.json()).toEqual({
      items: [{ name: "id", data_type: "integer", nullable: false, primary_key: true }],
    });

    const queried = await h.app.inject({
      method: "POST",
      url: "/v3/database/query",
      payload: {
        connection: "conn1",
        sql: "select id from orders where amount > $1",
        params: [10],
      },
    });
    expect(queried.statusCode).toBe(200);
    expect(queried.json()).toEqual({
      columns: ["id", "amount"],
      rows: [["1", null]],
      truncated: false,
      row_count: 1,
      elapsed_ms: 3,
    });

    for (const request of [
      { method: "POST" as const, url: "/v3/database/execute", payload: { connection: "conn1", sql: "update orders set amount = 1" } },
      { method: "POST" as const, url: "/v3/database/access-requests", payload: { namespace_id: "ns1", reason: "need access" } },
      { method: "GET" as const, url: "/v3/database/access-requests/req1" },
    ]) {
      expect((await h.app.inject(request)).statusCode).toBe(404);
    }
  });

  it("returns plugin_disabled before namespace ACL when the plugin is disabled", async () => {
    const h = harness({ pluginEnabled: false });
    const list = await h.app.inject({
      method: "GET",
      url: "/v3/database/connections?namespace_id=ns1",
    });
    expect(list.statusCode).toBe(409);
    expect(list.json()).toMatchObject({ message: "plugin_disabled:source.database" });
    expect(h.authorized).toEqual([]);

    const blocked = harness({ pluginEnabled: false });
    const requests: { method: "GET" | "POST"; url: string; payload?: Record<string, unknown> }[] = [
      { method: "GET", url: "/v3/database/connections" },
      { method: "POST", url: "/v3/database/describe", payload: { connection: "conn1" } },
      { method: "POST", url: "/v3/database/query", payload: { connection: "conn1", sql: "select 1" } },
    ];
    for (const entry of requests) {
      const response = await blocked.app.inject(entry);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ message: "plugin_disabled:source.database" });
    }
  });

  it("rejects JWT users on every agent route with 403", async () => {
    const h = harness({ principal: { kind: "user", userId: 7, orgId: 1 } });
    const requests: { method: "GET" | "POST"; url: string; payload?: Record<string, unknown> }[] = [
      { method: "GET", url: "/v3/database/connections" },
      { method: "POST", url: "/v3/database/describe", payload: { connection: "conn1" } },
      { method: "POST", url: "/v3/database/query", payload: { connection: "conn1", sql: "select 1" } },
    ];
    for (const entry of requests) {
      const response = await h.app.inject(entry);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ message: "api_key_required" });
    }
    expect(h.gateCalls).toEqual([]);
    expect(h.authorized).toEqual([]);
  });

  it("rejects unreadable namespace filters and invalid bodies", async () => {
    const h = harness({ readable: [2] });
    const filtered = await h.app.inject({
      method: "GET",
      url: "/v3/database/connections?namespace_id=ns2",
    });
    expect(filtered.statusCode).toBe(403);
    expect(filtered.json()).toMatchObject({ message: "permission_denied" });

    const invalidBody = await h.app.inject({
      method: "POST",
      url: "/v3/database/query",
      payload: { connection: "conn1", sql: "", params: [{ nested: true }] },
    });
    expect(invalidBody.statusCode).toBe(400);
  });
});
