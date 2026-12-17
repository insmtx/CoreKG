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
import type { DatabaseGrantService } from "../src/application/database-grant-service.js";
import type {
  DatabaseEnqueueResult,
  DatabaseRequestService,
  DatabaseRequestStatusResult,
} from "../src/application/database-request-service.js";
import type { NamespaceAccess, NamespacePrincipal } from "../src/application/namespace-access.js";
import type { DatabaseConnection } from "../src/domain/connection.js";
import type { DatabaseGrantLevel } from "../src/domain/database-grant.js";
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
    status: "active",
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
    connectionOf(7, "conn3", 2, "shared", "sqlite"),
    connectionOf(8, "conn4", 3, "reports", "mariadb"),
    connectionOf(9, "conn5", 2, "hidden", "postgres"),
  ];
  const levels = new Map<string, DatabaseGrantLevel>();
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
  const setLevel = (
    connectionPublicId: string,
    level: DatabaseGrantLevel,
    apiKeyId = 11,
  ): void => {
    const connection = connections.find((entry) => entry.publicId === connectionPublicId)!;
    levels.set(`${connection.namespaceId}:${connection.id}:${apiKeyId}`, level);
  };

  const connectionCalls: Array<{ orgId: number; namespaceId: number }> = [];
  const connectionService = {
    async list(orgId: number, namespaceId: number) {
      connectionCalls.push({ orgId, namespaceId });
      return connections.filter(
        (entry) => entry.orgId === orgId && entry.namespaceId === namespaceId,
      );
    },
  } as unknown as Pick<DatabaseConnectionService, "list">;

  const grantService = {
    async effectiveLevelForConnection(connection: DatabaseConnection, apiKeyId: number) {
      return levels.get(`${connection.namespaceId}:${connection.id}:${apiKeyId}`) ?? "none";
    },
  } as unknown as Pick<DatabaseGrantService, "effectiveLevelForConnection">;

  const executionCalls: Record<string, unknown[]> = {
    describeTables: [],
    describeColumns: [],
    query: [],
    execute: [],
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
        recordId: "rec1",
      };
    },
    async execute(actor: unknown, connectionId: string, sql: string, params: unknown) {
      executionCalls.execute!.push({ actor, connectionId, sql, params });
      return {
        columns: [],
        rows: [],
        truncated: false,
        rowCount: 0,
        elapsedMs: 2,
        affected: 1,
        recordId: "rec2",
      };
    },
  } as unknown as Pick<
    DatabaseExecutionService,
    "describeTables" | "describeColumns" | "query" | "execute"
  >;

  const enqueueExecuteCalls: unknown[] = [];
  const enqueueAccessCalls: unknown[] = [];
  const requestOwners = new Map<string, { apiKeyId: number; namespaceId?: number }>();
  const requestAnswers = new Map<string, DatabaseRequestStatusResult>();
  const consumed = new Set<string>();
  const requestService = {
    async enqueueExecute(...args: unknown[]): Promise<DatabaseEnqueueResult> {
      enqueueExecuteCalls.push(args);
      return { status: "pending", request: "req-exec", executed: false };
    },
    async enqueueAccess(...args: unknown[]): Promise<DatabaseEnqueueResult> {
      enqueueAccessCalls.push(args);
      return { status: "pending", request: "req-access", executed: false };
    },
    async status(
      actor: { orgId: number; apiKeyId: number },
      requestPublicId: string,
    ): Promise<DatabaseRequestStatusResult> {
      const owner = requestOwners.get(requestPublicId);
      if (owner === undefined || owner.apiKeyId !== actor.apiKeyId) {
        return { status: "unavailable", request: requestPublicId };
      }
      if (consumed.has(requestPublicId)) {
        return { status: "unavailable", request: requestPublicId };
      }
      const answer = requestAnswers.get(requestPublicId);
      if (answer === undefined) {
        return { status: "pending", request: requestPublicId };
      }
      consumed.add(requestPublicId);
      return answer;
    },
    async namespaceOfApiKeyRequest(
      _orgId: number,
      apiKeyId: number,
      requestPublicId: string,
    ): Promise<number | undefined> {
      const owner = requestOwners.get(requestPublicId);
      return owner?.apiKeyId === apiKeyId ? owner.namespaceId : undefined;
    },
  } as unknown as Pick<
    DatabaseRequestService,
    "enqueueExecute" | "enqueueAccess" | "status" | "namespaceOfApiKeyRequest"
  >;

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
    grants: grantService,
    execution: executionService,
    requests: requestService,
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
    state,
    setLevel,
    levels,
    connectionCalls,
    readableChecks,
    authorized,
    gateCalls,
    executionCalls,
    enqueueExecuteCalls,
    enqueueAccessCalls,
    requestOwners,
    requestAnswers,
    consumed,
  };
}

describe("database agent service", () => {
  it("lists authorized connections across readable namespaces with placeholders", async () => {
    const h = harness();
    h.setLevel("conn1", "read");
    h.setLevel("conn2", "ask");
    h.setLevel("conn3", "write");
    h.setLevel("conn4", "write");
    h.setLevel("conn5", "none");

    const items = await h.agent.listConnections(API_KEY_ACTOR);
    expect(items).toEqual([
      {
        id: "conn1",
        name: "orders",
        namespace_id: "ns1",
        kind: "postgres",
        parameter: "$1",
        access: "read",
      },
      {
        id: "conn2",
        name: "shared",
        namespace_id: "ns1",
        kind: "mysql",
        parameter: "?",
        access: "ask",
      },
      {
        id: "conn3",
        name: "shared",
        namespace_id: "ns1",
        kind: "sqlite",
        parameter: "?",
        access: "write",
      },
    ]);
    expect(await h.agent.listConnections(API_KEY_ACTOR, 2)).toEqual(items);
    expect(h.connectionCalls).not.toContainEqual({ orgId: 1, namespaceId: 3 });
  });

  it("denies operations when the API key cannot read the namespace", async () => {
    const h = harness({ readable: [] });
    h.setLevel("conn1", "write");
    h.setLevel("conn4", "write");

    await expect(
      h.agent.listConnections(API_KEY_ACTOR, 2),
    ).rejects.toMatchObject({ status: 403, message: "permission_denied" });
    expect(await h.agent.listConnections(API_KEY_ACTOR)).toEqual([]);
    await expect(
      h.agent.describe(API_KEY_ACTOR, { connection: "conn1" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.query(API_KEY_ACTOR, { connection: "conn1", sql: "select 1" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.execute(API_KEY_ACTOR, { connection: "conn1", sql: "update t set a = 1" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.requestAccess(API_KEY_ACTOR, { namespaceId: 2, reason: "need data" }),
    ).rejects.toMatchObject({ status: 403, message: "permission_denied" });
    expect(h.executionCalls.execute).toEqual([]);
    expect(h.enqueueExecuteCalls).toEqual([]);
    expect(h.enqueueAccessCalls).toEqual([]);
  });

  it("enforces the connection-level none/read/ask/write matrix", async () => {
    const h = harness();
    for (const level of ["none", "read", "ask", "write"] as const) {
      h.setLevel("conn1", level);
      h.executionCalls.query!.length = 0;
      h.executionCalls.execute!.length = 0;
      h.executionCalls.describeTables!.length = 0;
      h.enqueueExecuteCalls.length = 0;

      if (level === "none") {
        await expect(
          h.agent.describe(API_KEY_ACTOR, { connection: "conn1" }),
        ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
        await expect(
          h.agent.query(API_KEY_ACTOR, { connection: "conn1", sql: "select 1" }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(
          h.agent.execute(API_KEY_ACTOR, { connection: "conn1", sql: "update t set a = 1" }),
        ).rejects.toMatchObject({ status: 403 });
        continue;
      }

      const described = await h.agent.describe(API_KEY_ACTOR, {
        connection: "conn1",
        search: "ord",
        offset: 2,
      });
      expect(described).toEqual({ items: [{ name: "orders" }], truncated: true, offset: 2 });
      expect(h.executionCalls.describeTables![0]).toEqual({
        actor: {
          orgId: 1,
          namespaceId: 2,
          principalKind: "api_key",
          principalId: 11,
          actorId: 7,
        },
        connectionId: "conn1",
        opts: { search: "ord", offset: 2 },
      });

      const columns = await h.agent.describe(API_KEY_ACTOR, {
        connection: "conn1",
        table: "orders",
      });
      expect(columns).toEqual({
        items: [{ name: "id", data_type: "integer", nullable: false, primary_key: true }],
      });

      const queried = await h.agent.query(API_KEY_ACTOR, {
        connection: "conn1",
        sql: "select id from orders where id = $1",
        params: [1],
      });
      expect(queried).toEqual({
        columns: ["id", "amount"],
        rows: [["1", null]],
        truncated: false,
        row_count: 1,
        elapsed_ms: 3,
        record_id: "rec1",
      });

      if (level === "read") {
        await expect(
          h.agent.execute(API_KEY_ACTOR, {
            connection: "conn1",
            sql: "update orders set amount = 1",
          }),
        ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
        expect(h.executionCalls.execute).toEqual([]);
        expect(h.enqueueExecuteCalls).toEqual([]);
      } else if (level === "ask") {
        const result = await h.agent.execute(API_KEY_ACTOR, {
          connection: "conn1",
          sql: "update orders set amount = $1",
          params: [5],
        });
        expect(result).toEqual({ status: "pending", request: "req-exec", executed: false });
        expect(h.enqueueExecuteCalls).toHaveLength(1);
        expect(h.executionCalls.execute).toEqual([]);
      } else {
        const result = await h.agent.execute(API_KEY_ACTOR, {
          connection: "conn1",
          sql: "update orders set amount = $1",
          params: [5],
        });
        expect(result).toEqual({
          columns: [],
          rows: [],
          truncated: false,
          row_count: 0,
          elapsed_ms: 2,
          record_id: "rec2",
          affected: 1,
        });
        expect(h.executionCalls.execute).toEqual([
          {
            actor: {
              orgId: 1,
              namespaceId: 2,
              principalKind: "api_key",
              principalId: 11,
              actorId: 7,
            },
            connectionId: "conn1",
            sql: "update orders set amount = $1",
            params: [5],
          },
        ]);
        expect(h.enqueueExecuteCalls).toEqual([]);
      }
    }
  });

  it("resolves by public id or unique name and hides ambiguous or unreadable connections", async () => {
    const h = harness();
    h.setLevel("conn1", "read");
    h.setLevel("conn2", "read");
    h.setLevel("conn3", "read");
    h.setLevel("conn4", "write");

    expect(
      await h.agent.query(API_KEY_ACTOR, { connection: "orders", sql: "select 1" }),
    ).toMatchObject({ record_id: "rec1" });
    await expect(
      h.agent.query(API_KEY_ACTOR, { connection: "conn1", sql: "select 1" }),
    ).resolves.toMatchObject({ record_id: "rec1" });
    await expect(
      h.agent.query(API_KEY_ACTOR, { connection: "shared", sql: "select 1" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.query(API_KEY_ACTOR, { connection: "missing", sql: "select 1" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.query(API_KEY_ACTOR, { connection: "reports", sql: "select 1" }),
    ).rejects.toMatchObject({ status: 403, message: "database_access_denied" });
    await expect(
      h.agent.query(API_KEY_ACTOR, {
        namespaceId: 3,
        connection: "reports",
        sql: "select 1",
      }),
    ).rejects.toMatchObject({ status: 403, message: "permission_denied" });
  });

  it("forwards access requests and returns one-time status only to the owning key", async () => {
    const h = harness();
    const queued = await h.agent.requestAccess(API_KEY_ACTOR, {
      namespaceId: 2,
      reason: "sync orders",
      sql: "select id from orders",
      params: ["9007199254740993"],
    });
    expect(queued).toEqual({ status: "pending", request: "req-access", executed: false });
    expect(h.enqueueAccessCalls).toEqual([
      [
        { orgId: 1, apiKeyId: 11, userId: 7 },
        {
          namespaceId: 2,
          reason: "sync orders",
          sql: "select id from orders",
          params: ["9007199254740993"],
        },
      ],
    ]);

    h.requestOwners.set("req-owned", { apiKeyId: 11, namespaceId: 2 });
    h.requestAnswers.set("req-owned", {
      status: "granted",
      request: "req-owned",
      connection: { id: "conn1", name: "orders" },
    });
    h.requestOwners.set("req-other", { apiKeyId: 12, namespaceId: 2 });
    expect(await h.agent.requestStatus(API_KEY_ACTOR, "req-other")).toEqual({
      status: "unavailable",
      request: "req-other",
    });
    expect(await h.agent.requestStatus(API_KEY_ACTOR, "req-owned")).toEqual({
      status: "granted",
      request: "req-owned",
      connection: { id: "conn1", name: "orders" },
    });
    expect(await h.agent.requestStatus(API_KEY_ACTOR, "req-owned")).toEqual({
      status: "unavailable",
      request: "req-owned",
    });
  });
});

describe("database agent routes", () => {
  it("routes list/describe/query/execute/access-requests/status for API keys", async () => {
    const h = harness();
    h.setLevel("conn1", "write");
    h.requestOwners.set("req1", { apiKeyId: 11, namespaceId: 2 });
    h.requestAnswers.set("req1", { status: "denied", request: "req1" });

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
          access: "write",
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
      record_id: "rec1",
    });

    const executed = await h.app.inject({
      method: "POST",
      url: "/v3/database/execute",
      payload: { connection: "orders", sql: "update orders set amount = 1" },
    });
    expect(executed.statusCode).toBe(200);
    expect(executed.json()).toMatchObject({ affected: 1, record_id: "rec2" });

    const access = await h.app.inject({
      method: "POST",
      url: "/v3/database/access-requests",
      payload: { namespace_id: "ns1", reason: "need sync" },
    });
    expect(access.statusCode).toBe(200);
    expect(access.json()).toEqual({
      status: "pending",
      request: "req-access",
      executed: false,
    });

    const status = await h.app.inject({
      method: "GET",
      url: "/v3/database/access-requests/req1",
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ status: "denied", request: "req1" });
    const again = await h.app.inject({
      method: "GET",
      url: "/v3/database/access-requests/req1",
    });
    expect(again.json()).toEqual({ status: "unavailable", request: "req1" });
  });

  it("returns plugin_disabled before namespace ACL when the plugin is disabled", async () => {
    const h = harness({ pluginEnabled: false });
    h.setLevel("conn1", "write");

    const list = await h.app.inject({
      method: "GET",
      url: "/v3/database/connections?namespace_id=ns1",
    });
    expect(list.statusCode).toBe(409);
    expect(list.json()).toMatchObject({ message: "plugin_disabled:source.database" });
    expect(h.authorized).toEqual([]);

    const noNamespace = await h.app.inject({
      method: "POST",
      url: "/v3/database/query",
      payload: { connection: "conn1", sql: "select 1" },
    });
    expect(noNamespace.statusCode).toBe(409);

    const blocked = harness({ pluginEnabled: false });
    const requests: { method: "GET" | "POST"; url: string; payload?: Record<string, unknown> }[] = [
      { method: "GET", url: "/v3/database/connections" },
      {
        method: "POST",
        url: "/v3/database/describe",
        payload: { connection: "conn1" },
      },
      {
        method: "POST",
        url: "/v3/database/query",
        payload: { connection: "conn1", sql: "select 1" },
      },
      {
        method: "POST",
        url: "/v3/database/execute",
        payload: { connection: "conn1", sql: "update orders set amount = 1" },
      },
      {
        method: "POST",
        url: "/v3/database/access-requests",
        payload: { namespace_id: "ns1", reason: "need access" },
      },
      { method: "GET", url: "/v3/database/access-requests/missing" },
    ];
    for (const entry of requests) {
      const response = await blocked.app.inject(entry);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ message: "plugin_disabled:source.database" });
    }
  });

  it("rejects JWT users on every agent route with 403", async () => {
    const h = harness({
      principal: { kind: "user", userId: 7, orgId: 1 },
    });
    const requests: { method: "GET" | "POST"; url: string; payload?: Record<string, unknown> }[] = [
      { method: "GET", url: "/v3/database/connections" },
      { method: "POST", url: "/v3/database/describe", payload: { connection: "conn1" } },
      { method: "POST", url: "/v3/database/query", payload: { connection: "conn1", sql: "select 1" } },
      {
        method: "POST",
        url: "/v3/database/execute",
        payload: { connection: "conn1", sql: "update t set a = 1" },
      },
      {
        method: "POST",
        url: "/v3/database/access-requests",
        payload: { namespace_id: "ns1", reason: "need access" },
      },
      { method: "GET", url: "/v3/database/access-requests/req1" },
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
    h.setLevel("conn4", "write");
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

    const missingNamespace = await h.app.inject({
      method: "POST",
      url: "/v3/database/access-requests",
      payload: { reason: "need access" },
    });
    expect(missingNamespace.statusCode).toBe(400);
  });
});
