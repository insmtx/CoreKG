import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import type {
  DatabaseConnection,
  DatabaseConnectionService,
  DatabaseConnector,
  DatabaseGrantLevel,
  DatabaseGrantService,
  DatabaseQueryResult,
} from "@corekg/source";
import type { ReadScopeInput, SensitivityGate, SensitivityReadScope } from "@corekg/permission";
import type { FileService, ListFilesInput, StorageFile } from "@corekg/storage";
import {
  DatabaseSource,
  ObjectFilesSource,
  QuerySourceRegistry,
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  type QueryExecutionInput,
  type QueryPrincipal,
  type QuerySourceKind,
} from "../src/index.js";

async function captureError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected an AppError");
}

const userPrincipal: QueryPrincipal = { kind: "user", userId: 7, orgId: 3 };
const apiKeyPrincipal: QueryPrincipal = { kind: "api_key", userId: 7, orgId: 3, apiKeyId: 11 };

const fullLimits = { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 };

function baseInput(kind: QuerySourceKind, overrides: Partial<QueryExecutionInput> = {}): QueryExecutionInput {
  return {
    orgId: 3,
    namespaceId: 42,
    sourcePublicId: "qs_db",
    source: {
      publicId: "qs_db",
      sourceKind: kind,
      ownerKey: "conn-1",
      capabilities: { connection_id: "dbc_1" },
    },
    principal: userPrincipal,
    limits: fullLimits,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// DatabaseSource fakes
// ---------------------------------------------------------------------------

/** Internal numeric id stays distinct from public ids so leaks are visible. */
function connectionFixture(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: 5,
    publicId: "dbc_1",
    orgId: 3,
    namespaceId: 42,
    name: "warehouse",
    driver: "postgres",
    dsnRef: "SOURCE_WAREHOUSE_DSN",
    schemaName: "public",
    allowedTables: [{ name: "orders", columns: ["id"] }],
    status: "active",
    lastTestOk: null,
    lastTestedAt: null,
    createdBy: 7,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

type ConnectionsPort = Pick<DatabaseConnectionService, "getByPublicId">;

function fakeConnections(connection: DatabaseConnection | undefined): {
  port: ConnectionsPort;
  calls: Array<[number, number, string]>;
} {
  const calls: Array<[number, number, string]> = [];
  return {
    calls,
    port: {
      async getByPublicId(orgId, namespaceId, publicId) {
        calls.push([orgId, namespaceId, publicId]);
        if (connection === undefined) {
          throw new AppError(
            "database_connection_not_found",
            404,
            "database_connection_not_found",
          );
        }
        return connection;
      },
    },
  };
}

type ConnectorPort = Pick<DatabaseConnector, "queryReadonly" | "validateReadonlyQuery">;

const queryResult = (overrides: Partial<DatabaseQueryResult> = {}): DatabaseQueryResult => ({
  columns: ["id", "name"],
  rows: [
    ["1", null],
    ["2", "x"],
  ],
  truncated: false,
  rowCount: 2,
  elapsedMs: 3,
  ...overrides,
});

function fakeConnector(
  result: DatabaseQueryResult,
  behavior: { validateThrows?: unknown; queryThrows?: unknown } = {},
): {
  connector: ConnectorPort;
  queries: Array<{ config: unknown; sql: string; params: unknown[] | undefined }>;
  validated: string[];
} {
  const queries: Array<{ config: unknown; sql: string; params: unknown[] | undefined }> = [];
  const validated: string[] = [];
  const connector: ConnectorPort = {
    async queryReadonly(config, sql, params) {
      if (behavior.queryThrows !== undefined) throw behavior.queryThrows;
      queries.push({ config, sql, params });
      return result;
    },
  };
  if (behavior.validateThrows === undefined) {
    connector.validateReadonlyQuery = (sql) => {
      validated.push(sql);
    };
  } else {
    connector.validateReadonlyQuery = () => {
      throw behavior.validateThrows;
    };
  }
  return { connector, queries, validated };
}

type GrantsPort = Pick<DatabaseGrantService, "effectiveLevelForConnection">;

function fakeGrants(level: DatabaseGrantLevel): {
  port: GrantsPort;
  calls: Array<[unknown, number]>;
} {
  const calls: Array<[unknown, number]> = [];
  return {
    calls,
    port: {
      async effectiveLevelForConnection(connection, apiKeyId) {
        calls.push([connection, apiKeyId]);
        return level;
      },
    },
  };
}

function databaseSource(
  overrides: {
    connection?: DatabaseConnection | undefined;
    result?: DatabaseQueryResult;
    behavior?: { validateThrows?: unknown; queryThrows?: unknown };
    grants?: DatabaseGrantLevel | undefined;
  } = {},
): {
  source: DatabaseSource;
  connections: { port: ConnectionsPort; calls: Array<[number, number, string]> };
  connector: ReturnType<typeof fakeConnector>;
  grants: ReturnType<typeof fakeGrants> | undefined;
} {
  const connections = fakeConnections(
    "connection" in overrides ? overrides.connection : connectionFixture(),
  );
  const connector = fakeConnector(overrides.result ?? queryResult(), overrides.behavior ?? {});
  const grants = overrides.grants === undefined ? undefined : fakeGrants(overrides.grants);
  const source = new DatabaseSource("database_connection", {
    connections: connections.port,
    connector: connector.connector,
    ...(grants === undefined ? {} : { grants: grants.port }),
  });
  return { source, connections, connector, grants };
}

// ---------------------------------------------------------------------------
// ObjectFilesSource fakes
// ---------------------------------------------------------------------------

function storageFile(n: number, overrides: Partial<StorageFile> = {}): StorageFile {
  return {
    id: 100 + n,
    publicId: `fil_${n}`,
    orgId: 3,
    namespaceId: 42,
    ownerKind: "platform",
    ownerKey: "document",
    purpose: "source",
    filename: `report-${n}.csv`,
    mimeType: "text/csv",
    mediaKind: "table",
    sizeBytes: 120 + n,
    sha256: "hash",
    sensitivity: "internal",
    metadata: {},
    retentionClass: "generic_file",
    expiresAt: null,
    status: "active",
    createdBy: 7,
    createdAt: new Date("2026-02-03T04:05:06.000Z"),
    updatedAt: new Date("2026-02-03T04:05:06.000Z"),
    ...overrides,
  };
}

const readScopeFixture: SensitivityReadScope = {
  levels: ["public", "internal"],
  restrictedAllowIds: [9],
};

function fakeGate(scope: SensitivityReadScope): {
  gate: Pick<SensitivityGate, "readScope">;
  calls: ReadScopeInput[];
} {
  const calls: ReadScopeInput[] = [];
  return {
    calls,
    gate: {
      async readScope(input) {
        calls.push(input);
        return scope;
      },
    },
  };
}

function fakeFiles(files: StorageFile[]): {
  files: Pick<FileService, "listFiles">;
  calls: ListFilesInput[];
} {
  const calls: ListFilesInput[] = [];
  return {
    calls,
    files: {
      async listFiles(input) {
        calls.push(input);
        return files;
      },
    },
  };
}

function objectFilesSource(
  opts: {
    scope?: SensitivityReadScope;
    files?: StorageFile[];
  } = {},
): {
  source: ObjectFilesSource;
  gate: ReturnType<typeof fakeGate>;
  files: ReturnType<typeof fakeFiles>;
} {
  const gate = fakeGate(opts.scope ?? readScopeFixture);
  const files = fakeFiles(opts.files ?? []);
  return {
    source: new ObjectFilesSource({ files: files.files, sensitivity: gate.gate }),
    gate,
    files,
  };
}

// ---------------------------------------------------------------------------

describe("DatabaseSource", () => {
  it("passes sql/params untouched to queryReadonly with the connector config", async () => {
    const { source, connector, connections } = databaseSource();
    const result = await source.execute(
      baseInput("database_connection", { query: " select id from orders ", params: ["a", 1] }),
    );
    expect(connector.validated).toEqual([" select id from orders "]);
    expect(connector.queries).toHaveLength(1);
    expect(connector.queries[0]).toEqual({
      config: {
        dsn_ref: "SOURCE_WAREHOUSE_DSN",
        schema: "public",
        tables: [{ name: "orders", columns: ["id"] }],
      },
      sql: " select id from orders ",
      params: ["a", 1],
    });
    expect(connections.calls).toEqual([[3, 42, "dbc_1"]]);
    expect(result.rowCount).toBe(2);
    expect(result.elapsedMs).toBe(3);
  });

  it("falls back to input.input.sql/params when query/params are absent", async () => {
    const { source, connector } = databaseSource();
    await source.execute(
      baseInput("database_connection", { input: { sql: "select 1", params: [null, true] } }),
    );
    expect(connector.queries[0]!.sql).toBe("select 1");
    expect(connector.queries[0]!.params).toEqual([null, true]);
  });

  it("normalizes cells to string|null and re-counts rows", async () => {
    const { source } = databaseSource({
      result: queryResult({
        rows: [[1, null], [2, "x"]] as unknown as DatabaseQueryResult["rows"],
      }),
    });
    const result = await source.execute(baseInput("database_connection", { query: "select 1" }));
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([
      ["1", null],
      ["2", "x"],
    ]);
    for (const row of result.rows) {
      for (const cell of row) {
        expect(cell === null || typeof cell === "string").toBe(true);
      }
    }
    expect(result.bytesReturned).toBeGreaterThan(0);
    expect(result.truncated).toBe(false);
  });

  it("passes the connector truncated flag through and keeps row budget", async () => {
    const { source } = databaseSource({ result: queryResult({ truncated: true }) });
    const result = await source.execute(baseInput("database_connection", { query: "select 1" }));
    expect(result.truncated).toBe(true);
  });

  it("rejects missing/empty connection_id with 400 before any lookup", async () => {
    for (const capabilities of [{}, { connection_id: "" }, { connection_id: 5 }] as const) {
      const { source, connections } = databaseSource();
      const error = await captureError(() =>
        source.execute(
          baseInput("database_connection", {
            query: "select 1",
            source: {
              publicId: "qs_db",
              sourceKind: "database_connection",
              ownerKey: "k",
              capabilities,
            },
          }),
        ),
      );
      expect(error.code).toBe("invalid_source_capabilities");
      expect(error.status).toBe(400);
      expect(connections.calls).toHaveLength(0);
    }
  });

  it("maps a missing connection to 404 database_connection_not_found", async () => {
    const { source } = databaseSource({ connection: undefined });
    const error = await captureError(() =>
      source.execute(baseInput("database_connection", { query: "select 1" })),
    );
    expect(error.code).toBe("database_connection_not_found");
    expect(error.status).toBe(404);
  });

  it("treats a nullish connection lookup result as 404", async () => {
    const broken = {
      getByPublicId: async () => undefined as unknown as DatabaseConnection,
    };
    const fake = fakeConnector(queryResult());
    const source = new DatabaseSource("olap", {
      connections: broken,
      connector: fake.connector,
    });
    const error = await captureError(() =>
      source.execute(
        baseInput("olap", { query: "select 1", source: { ...baseInput("olap").source } }),
      ),
    );
    expect(error.code).toBe("database_connection_not_found");
    expect(error.status).toBe(404);
  });

  it("rejects non-active connections with 409 database_connection_disabled", async () => {
    const { source, connector } = databaseSource({
      connection: connectionFixture({ status: "disabled" }),
    });
    const error = await captureError(() =>
      source.execute(baseInput("database_connection", { query: "select 1" })),
    );
    expect(error.code).toBe("database_connection_disabled");
    expect(error.status).toBe(409);
    expect(connector.queries).toHaveLength(0);
  });

  it.each(["read", "write"] as const)("allows api_key with grant level %s", async (level) => {
    const { source, grants, connector } = databaseSource({ grants: level });
    const result = await source.execute(
      baseInput("database_connection", { query: "select 1", principal: apiKeyPrincipal }),
    );
    expect(result.rowCount).toBe(2);
    expect(grants!.calls).toHaveLength(1);
    expect(grants!.calls[0]![1]).toBe(11);
    expect(connector.queries).toHaveLength(1);
    expect((grants!.calls[0]![0] as DatabaseConnection).publicId).toBe("dbc_1");
  });

  it.each(["ask", "none"] as const)("denies api_key with grant level %s with 403", async (level) => {
    const { source, connector } = databaseSource({ grants: level });
    const error = await captureError(() =>
      source.execute(baseInput("database_connection", { query: "select 1", principal: apiKeyPrincipal })),
    );
    expect(error.code).toBe("database_grant_denied");
    expect(error.status).toBe(403);
    expect(connector.queries).toHaveLength(0);
  });

  it("fails closed when an api_key principal has no grants port", async () => {
    const { source, connector } = databaseSource();
    const error = await captureError(() =>
      source.execute(baseInput("database_connection", { query: "select 1", principal: apiKeyPrincipal })),
    );
    expect(error.code).toBe("database_grant_denied");
    expect(error.status).toBe(403);
    expect(connector.queries).toHaveLength(0);
  });

  it("rejects an api_key principal without an apiKeyId with 403", async () => {
    const { source } = databaseSource({ grants: "read" });
    const error = await captureError(() =>
      source.execute(
        baseInput("database_connection", {
          query: "select 1",
          principal: { kind: "api_key", userId: 7, orgId: 3 },
        }),
      ),
    );
    expect(error.code).toBe("api_key_principal_required");
    expect(error.status).toBe(403);
  });

  it("skips the grant check for user principals", async () => {
    const { source, grants } = databaseSource({ grants: "none" });
    await source.execute(baseInput("database_connection", { query: "select 1" }));
    expect(grants!.calls).toHaveLength(0);
  });

  it("rejects missing/blank SQL with 400 query_required", async () => {
    for (const overrides of [
      {},
      { query: "   " },
      { input: { sql: "" } },
    ] satisfies Array<{ query?: string; input?: Record<string, unknown> }>) {
      const { source, connections } = databaseSource();
      const error = await captureError(() =>
        source.execute(baseInput("database_connection", { ...overrides })),
      );
      expect(error.code).toBe("query_required");
      expect(error.status).toBe(400);
      // R10: the connection lookup runs before the SQL check.
      expect(connections.calls).toHaveLength(1);
    }
  });

  it.each([
    ["non-array", "select"],
    ["object entry", [{ a: 1 }]],
    ["nested array", [["x"]]],
    ["undefined entry", [undefined]],
    ["too many params", Array.from({ length: 257 }, () => 1)],
  ])("rejects invalid params (%s) with 400 invalid_params", async (_label, raw) => {
    const { source, connector } = databaseSource();
    const error = await captureError(() =>
      source.execute(baseInput("database_connection", { query: "select 1", params: raw as unknown[] })),
    );
    expect(error.code).toBe("invalid_params");
    expect(error.status).toBe(400);
    expect(connector.queries).toHaveLength(0);
  });

  it("maps validateReadonlyQuery failures to 400 invalid_query without the driver message", async () => {
    const { source, connector } = databaseSource({
      behavior: { validateThrows: new Error("multi statement at SECRET-HOST") },
    });
    const error = await captureError(() =>
      source.execute(baseInput("database_connection", { query: "drop table users" })),
    );
    expect(error.code).toBe("invalid_query");
    expect(error.status).toBe(400);
    expect(error.message).not.toContain("SECRET-HOST");
    expect(error.message).not.toContain("drop table");
    expect(connector.queries).toHaveLength(0);
  });

  it("runs fine on a connector without validateReadonlyQuery", async () => {
    const connections = fakeConnections(connectionFixture());
    const seen: Array<{ sql: string }> = [];
    const connector: ConnectorPort = {
      async queryReadonly(_config, sql) {
        seen.push({ sql });
        return queryResult();
      },
    };
    const source = new DatabaseSource("database_connection", {
      connections: connections.port,
      connector,
    });
    await source.execute(baseInput("database_connection", { query: "select 1" }));
    expect(seen).toEqual([{ sql: "select 1" }]);
  });

  it("maps driver failures to 502 database_query_failed without DSN or message", async () => {
    const { source } = databaseSource({
      behavior: { queryThrows: new Error(`connect failed on ${"postgres://user:pw@SECRET-HOST/db"}`) },
    });
    const error = await captureError(() =>
      source.execute(baseInput("database_connection", { query: "select 1" })),
    );
    expect(error.code).toBe("database_query_failed");
    expect(error.status).toBe(502);
    expect(error.message).not.toContain("SECRET-HOST");
    expect(error.message).not.toContain("select 1");
  });

  it("truncates rows to limits.maxRows and drops rows over limits.maxBytes", async () => {
    const wide = queryResult({
      columns: ["id", "blob"],
      rows: [
        ["1", "y".repeat(1000)],
        ["2", "y".repeat(1000)],
      ],
    });
    const rowCut = databaseSource();
    const byRows = await rowCut.source.execute(
      baseInput("database_connection", {
        query: "select 1",
        limits: { maxRows: 1, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 },
      }),
    );
    expect(byRows.rows).toHaveLength(1);
    expect(byRows.rowCount).toBe(1);
    expect(byRows.truncated).toBe(true);

    const byteCut = databaseSource({ result: wide });
    const byBytes = await byteCut.source.execute(
      baseInput("database_connection", {
        query: "select 1",
        limits: { maxRows: QUERY_MAX_ROWS, maxBytes: 1500, timeoutMs: 15_000 },
      }),
    );
    expect(byBytes.rows).toHaveLength(1);
    expect(byBytes.truncated).toBe(true);
    expect(byBytes.bytesReturned).toBeLessThanOrEqual(1500);
  });

  it("describes a static descriptor per registered kind", async () => {
    const connections = fakeConnections(connectionFixture());
    const fake = fakeConnector(queryResult());
    for (const [kind, displayName] of [
      ["database_connection", "Database connection"],
      ["olap", "OLAP source"],
    ] as const) {
      const source = new DatabaseSource(kind, { connections: connections.port, connector: fake.connector });
      const descriptor = await source.describe({ orgId: 3, namespaceId: 42, sourcePublicId: "qs_db" });
      expect(descriptor.kind).toBe(kind);
      expect(descriptor.displayName).toBe(displayName);
      expect(descriptor.sourcePublicId).toBe("qs_db");
      expect(descriptor.capabilities).toEqual({});
      expect(descriptor.limits).toEqual({ maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 });
    }
  });
});

// ---------------------------------------------------------------------------

describe("ObjectFilesSource", () => {
  it("pushes the read scope down with org/namespace scoping and defaults", async () => {
    const { source, gate, files } = objectFilesSource({ files: [storageFile(1)] });
    await source.execute(baseInput("object_files", {}));
    expect(gate.calls).toEqual([
      { principal: { kind: "user", userId: 7, orgId: 3 }, namespaceId: 42, action: "read" },
    ]);
    expect(files.calls).toEqual([
      {
        orgId: 3,
        namespaceId: 42,
        sensitivityLevels: ["public", "internal"],
        restrictedAllowIds: [9],
        limit: 50,
        offset: 0,
      },
    ]);
  });

  it("maps the api_key principal into the gate", async () => {
    const { source, gate } = objectFilesSource();
    await source.execute(baseInput("object_files", { principal: apiKeyPrincipal }));
    expect(gate.calls[0]!.principal).toEqual({
      kind: "api_key",
      userId: 7,
      orgId: 3,
      apiKeyId: 11,
    });
  });

  it("maps files to the exact public columns with no storage locator", async () => {
    const { source } = objectFilesSource({
      files: [storageFile(1), storageFile(2, { sensitivity: "public" })],
    });
    const result = await source.execute(baseInput("object_files", {}));
    expect(result.columns).toEqual([
      "file_id",
      "filename",
      "mime_type",
      "media_kind",
      "size_bytes",
      "sensitivity",
      "created_at",
    ]);
    expect(result.rows).toEqual([
      ["fil_1", "report-1.csv", "text/csv", "table", "121", "internal", "2026-02-03T04:05:06.000Z"],
      ["fil_2", "report-2.csv", "text/csv", "table", "122", "public", "2026-02-03T04:05:06.000Z"],
    ]);
    expect(result.rowCount).toBe(2);
    expect(JSON.stringify(result.rows)).not.toContain("storage_uri");
    expect(JSON.stringify(result.rows)).not.toContain("101"); // internal ids stay hidden
  });

  it("passes filename and media_kind filters plus offset through", async () => {
    const { source, files } = objectFilesSource();
    await source.execute(
      baseInput("object_files", {
        input: { filename: "a.csv", media_kind: "image", limit: 7, offset: 3 },
      }),
    );
    expect(files.calls[0]).toEqual({
      orgId: 3,
      namespaceId: 42,
      sensitivityLevels: ["public", "internal"],
      restrictedAllowIds: [9],
      filename: "a.csv",
      mediaKind: "image",
      limit: 7,
      offset: 3,
    });
  });

  it.each([
    ["null", null],
    ["array", []],
    ["unknown key", { order: "recent" }],
    ["empty filename", { filename: "" }],
    ["long filename", { filename: "x".repeat(513) }],
    ["bad media_kind", { media_kind: "holo" }],
    ["bad sensitivity", { sensitivity: "secret" }],
    ["limit 0", { limit: 0 }],
    ["limit 1001", { limit: 1001 }],
    ["fractional limit", { limit: 1.5 }],
    ["negative offset", { offset: -1 }],
  ])("rejects invalid options (%s) with 400 before any call", async (_label, raw) => {
    const { source, gate, files } = objectFilesSource();
    const error = await captureError(() =>
      source.execute(baseInput("object_files", { input: raw as Record<string, unknown> })),
    );
    expect(error.code).toBe("invalid_params");
    expect(error.status).toBe(400);
    expect(gate.calls).toHaveLength(0);
    expect(files.calls).toHaveLength(0);
  });

  it("caps limit at limits.maxRows", async () => {
    const { source, files } = objectFilesSource();
    await source.execute(
      baseInput("object_files", {
        input: { limit: 1000 },
        limits: { maxRows: 5, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 },
      }),
    );
    expect(files.calls[0]!.limit).toBe(5);
  });

  it("returns an empty (but shaped) result when the sensitivity filter is outside the scope", async () => {
    const { source, files } = objectFilesSource();
    const result = await source.execute(
      baseInput("object_files", { input: { sensitivity: "confidential" } }),
    );
    expect(result.columns).toEqual([
      "file_id",
      "filename",
      "mime_type",
      "media_kind",
      "size_bytes",
      "sensitivity",
      "created_at",
    ]);
    expect(result.rows).toEqual([]);
    expect(result.rowCount).toBe(0);
    expect(files.calls).toHaveLength(0);
  });

  it("filters a readable non-restricted level to that level only", async () => {
    const { source, files } = objectFilesSource({
      scope: { levels: ["public", "internal", "confidential"], restrictedAllowIds: [] },
      files: [storageFile(1, { sensitivity: "confidential" })],
    });
    const result = await source.execute(
      baseInput("object_files", { input: { sensitivity: "confidential" } }),
    );
    expect(files.calls[0]!.sensitivityLevels).toEqual(["confidential"]);
    expect(files.calls[0]!.restrictedAllowIds).toEqual([]);
    expect(result.rowCount).toBe(1);
  });

  it("restricted filter keeps sys_admin on the level and others on explicit ids", async () => {
    const admin = objectFilesSource({
      scope: { levels: ["public", "internal", "confidential", "restricted"], restrictedAllowIds: [] },
    });
    await admin.source.execute(baseInput("object_files", { input: { sensitivity: "restricted" } }));
    expect(admin.files.calls[0]).toMatchObject({
      sensitivityLevels: ["restricted"],
      restrictedAllowIds: [],
    });

    const member = objectFilesSource({
      scope: { levels: ["public", "internal"], restrictedAllowIds: [7, 8] },
    });
    await member.source.execute(baseInput("object_files", { input: { sensitivity: "restricted" } }));
    expect(member.files.calls[0]).toMatchObject({
      sensitivityLevels: [],
      restrictedAllowIds: [7, 8],
    });
  });

  it("truncates rows by limits.maxRows and maxBytes", async () => {
    const { source } = objectFilesSource({
      files: [storageFile(1), storageFile(2), storageFile(3)],
    });
    const byRows = await source.execute(
      baseInput("object_files", {
        limits: { maxRows: 2, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 },
      }),
    );
    expect(byRows.rows.map((row) => row[0])).toEqual(["fil_1", "fil_2"]);
    expect(byRows.truncated).toBe(true);

    const { source: big } = objectFilesSource({
      files: [storageFile(1, { filename: "y".repeat(1000) }), storageFile(2)],
    });
    const byBytes = await big.execute(
      baseInput("object_files", {
        limits: { maxRows: QUERY_MAX_ROWS, maxBytes: 1200, timeoutMs: 15_000 },
      }),
    );
    expect(byBytes.rows).toHaveLength(1);
    expect(byBytes.truncated).toBe(true);
  });

  it("propagates AppError codes and wraps other errors as 502 query_source_failed", async () => {
    const gate = fakeGate(readScopeFixture);
    const denied = new ObjectFilesSource({
      files: {
        async listFiles() {
          throw new AppError("storage_file_not_found", 404, "SECRET-SCOPE");
        },
      },
      sensitivity: gate.gate,
    });
    const propagated = await captureError(() => denied.execute(baseInput("object_files", {})));
    expect(propagated.code).toBe("storage_file_not_found");
    expect(propagated.status).toBe(404);

    const crashing = new ObjectFilesSource({
      files: {
        async listFiles() {
          throw new Error("pool exploded at SECRET-HOST");
        },
      },
      sensitivity: gate.gate,
    });
    const wrapped = await captureError(() => crashing.execute(baseInput("object_files", {})));
    expect(wrapped.code).toBe("query_source_failed");
    expect(wrapped.status).toBe(502);
    expect(wrapped.message).not.toContain("SECRET-HOST");
  });

  it("describes a static descriptor with default limits", async () => {
    const { source } = objectFilesSource();
    const descriptor = await source.describe({ orgId: 3, namespaceId: 42, sourcePublicId: "qs_f" });
    expect(descriptor.kind).toBe("object_files");
    expect(descriptor.displayName).toBe("Object files");
    expect(descriptor.capabilities).toEqual({});
    expect(descriptor.limits).toEqual({ maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 });
  });
});

describe("registry seam", () => {
  it("resolves database_connection, olap and object_files adapters side by side", () => {
    const connections = fakeConnections(connectionFixture());
    const fake = fakeConnector(queryResult());
    const { gate, files } = { gate: fakeGate(readScopeFixture), files: fakeFiles([]) };
    const registry = new QuerySourceRegistry();
    const db = new DatabaseSource("database_connection", {
      connections: connections.port,
      connector: fake.connector,
    });
    const olap = new DatabaseSource("olap", {
      connections: connections.port,
      connector: fake.connector,
    });
    const objectFiles = new ObjectFilesSource({ files: files.files, sensitivity: gate.gate });
    registry.register(db);
    registry.register(olap);
    registry.register(objectFiles);
    expect(registry.resolve("database_connection")).toBe(db);
    expect(registry.resolve("olap")).toBe(olap);
    expect(registry.resolve("object_files")).toBe(objectFiles);
  });
});
