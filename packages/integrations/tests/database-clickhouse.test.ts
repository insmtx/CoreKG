import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import {
  bindClickHouseQuery,
  closeDatabaseConnectionPools,
  databaseConfigOf,
  databaseDriverAdapter,
  databaseDriverForDsn,
  databaseTargetFingerprint,
  describeDatabaseColumns,
  describeDatabaseTables,
  readDatabaseTableRows,
  runDatabaseExecute,
  runDatabaseQuery,
  testDatabaseEngine,
  type DatabaseEngineTarget,
} from "../src/source-connectors/index.js";

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function withClickHouseStub(
  handler: (
    request: IncomingMessage,
    body: string,
    url: URL,
  ) => { status?: number; headers?: Record<string, string>; body?: string },
  fn: (dsn: string, requests: URL[]) => Promise<void>,
): Promise<void> {
  const requests: URL[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      requests.push(url);
      const result = handler(request, body, url);
      response.writeHead(result.status ?? 200, {
        "content-type": "text/plain; charset=utf-8",
        ...(result.headers ?? {}),
      });
      response.end(result.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("stub server did not bind");
  }
  try {
    await fn(`clickhouse://tester:secret@127.0.0.1:${address.port}/analytics`, requests);
  } finally {
    await closeDatabaseConnectionPools();
    await closeServer(server);
  }
}

describe("clickhouse driver binding", () => {
  it("rewrites only unquoted placeholders with parameter types", () => {
    const bound = bindClickHouseQuery(
      "select '?', \"a?\", `b?`, ? as i, ? as d, ? as s, ? as b, ? as n from t where id = ?",
      [7, 1.5, "it's ?", true, null, 9],
    );
    expect(bound.sql).toBe(
      "select '?', \"a?\", `b?`, {p1:Int64} as i, {p2:Float64} as d, {p3:String} as s, {p4:UInt8} as b, {p5:Nullable(String)} as n from t where id = {p6:Int64}",
    );
    expect(bound.queryParams).toEqual({
      p1: 7,
      p2: 1.5,
      p3: "it's ?",
      p4: true,
      p5: null,
      p6: 9,
    });
  });

  it("handles doubled quotes and rejects parameter count mismatches", () => {
    expect(bindClickHouseQuery("select 'it''s ?', ?", [1]).sql).toBe(
      "select 'it''s ?', {p1:Int64}",
    );
    expect(() => bindClickHouseQuery("select ?", [])).toThrow(
      /parameter_count_mismatch/,
    );
    expect(() => bindClickHouseQuery("select 1", [1])).toThrow(
      /parameter_count_mismatch/,
    );
  });

  it("registers clickhouse and resolves DSN schemes", () => {
    expect(databaseDriverForDsn("clickhouse://u:p@localhost/db")).toBe("clickhouse");
    expect(databaseDriverForDsn("clickhouses://u:p@localhost/db")).toBe("clickhouse");
    expect(databaseDriverForDsn("postgresql://u:p@localhost/db")).toBe("postgres");
    expect(databaseDriverForDsn("mysql2://u:p@localhost/db")).toBe("mysql");
    expect(databaseDriverForDsn("mariadb://u:p@localhost/db")).toBe("mariadb");
    expect(databaseDriverForDsn("/tmp/example.sqlite")).toBe("sqlite");
    expect(databaseDriverForDsn("oracle://u:p@localhost/db")).toBeUndefined();
    expect(databaseDriverAdapter("clickhouse").quoteIdentifier('a"b')).toBe('"a""b"');
    expect(databaseDriverAdapter("clickhouse").placeholder(1)).toBe("?");
  });

  it("detects clickhouse config and fingerprints without password secrets", async () => {
    process.env.SOURCE_TEST_CLICKHOUSE = "clickhouse://u:pw@ch.local:8123/analytics";
    expect(
      databaseConfigOf(
        { dsn_ref: "SOURCE_TEST_CLICKHOUSE", schema: "", tables: [] },
        { allowEmptyTables: true },
      ).driver,
    ).toBe("clickhouse");
    const base: DatabaseEngineTarget = {
      driver: "clickhouse",
      dsn: "clickhouse://u:first@ch.local:8123/analytics?mode=fast&password=one",
      schema: "",
      allowedTables: [],
    };
    const same = await databaseTargetFingerprint(base);
    const changedPassword = await databaseTargetFingerprint({
      ...base,
      dsn: "clickhouse://u:second@ch.local:8123/analytics?mode=fast&password=two",
    });
    const changedHost = await databaseTargetFingerprint({
      ...base,
      dsn: "clickhouse://u:first@other.local:8123/analytics?mode=fast&password=one",
    });
    expect(same).toMatch(/^[0-9a-f]{64}$/);
    expect(changedPassword).toBe(same);
    expect(changedHost).not.toBe(same);
  });
});

describe("clickhouse engine adapter (stubbed HTTP)", () => {
  it("runs readonly queries with server settings, bound params and truncation", async () => {
    await withClickHouseStub(
      (_request, body) => {
        if (body.includes("system.tables")) {
          return {
            body: '["name"]\n["String"]\n["events"]\n',
          };
        }
        return {
          body:
            '["id","name","big"]\n["UInt64","String","Nullable(String)"]\n["1","alpha","9007199254740993"]\n["2",null,null]\n["3","gamma","3"]\n',
        };
      },
      async (dsn) => {
        const target: DatabaseEngineTarget = {
          driver: "clickhouse",
          dsn,
          schema: "",
          allowedTables: [],
        };
        const result = await runDatabaseQuery(
          target,
          { sql: "select id, name, big from events where id > ? order by id", params: [0] },
          { maxRows: 2, maxBytes: 512 * 1024 },
        );
        expect(result.columns).toEqual(["id", "name", "big"]);
        expect(result.rows).toEqual([
          ["1", "alpha", "9007199254740993"],
          ["2", null, null],
        ]);
        expect(result.truncated).toBe(true);
        expect(result.rowCount).toBe(2);
      },
    );
  });

  it("sends query settings, bound params and keeps compression off", async () => {
    let queryUrl: URL | undefined;
    let queryBody = "";
    let commandHeader = "";
    await withClickHouseStub(
      (_request, body, url) => {
        if (body.trim().toLowerCase().startsWith("insert")) {
          commandHeader = body;
          return {
            headers: {
              "X-ClickHouse-Summary": JSON.stringify({ written_rows: "2" }),
            },
          };
        }
        queryUrl = url;
        queryBody = body;
        return {
          body:
            '["id","name"]\n["UInt64","String"]\n["1","a"]\n["2","b"]\n',
        };
      },
      async (dsn) => {
        const target: DatabaseEngineTarget = {
          driver: "clickhouse",
          dsn,
          schema: "analytics",
          allowedTables: [],
        };
        const queried = await runDatabaseQuery(target, {
          sql: "select id, name from events where id > ? order by id",
          params: [0],
        });
        expect(queried.rows).toEqual([["1", "a"], ["2", "b"]]);
        expect(queryUrl?.searchParams.get("readonly")).toBe("1");
        expect(queryUrl?.searchParams.get("max_execution_time")).toBe("15");
        expect(queryUrl?.searchParams.get("output_format_json_quote_64bit_integers")).toBe("1");
        expect(queryUrl?.searchParams.get("enable_http_compression")).toBeNull();
        expect(queryUrl?.searchParams.get("param_p1")).toBe("0");
        expect(queryUrl?.searchParams.get("accept-encoding")).toBeNull();
        expect(queryBody).toContain("{p1:Int64}");
        const inserted = await runDatabaseExecute(target, {
          sql: "insert into events (id, name) values (?, ?)",
          params: [3, "c"],
        });
        expect(inserted.affected).toBe(2);
        expect(commandHeader).toContain("insert into events");
        expect(commandHeader).toContain("{p1:Int64}");
      },
    );
  });

  it("browses tables and columns through system tables", async () => {
    await withClickHouseStub(
      (_request, body) => {
        if (body.includes("from system.columns")) {
          return {
            body:
              '["name","type","is_in_primary_key"]\n["String","String","UInt8"]\n["id","UInt64","1"]\n["name","Nullable(String)","0"]\n["amount","Decimal(10,2)","0"]\n',
          };
        }
        if (body.includes("from system.tables")) {
          if (body.includes("limit 1")) {
            return { body: '["name"]\n["String"]\n["events"]\n' };
          }
          return {
            body: '["name"]\n["String"]\n["events"]\n',
          };
        }
        if (body.includes("version()")) {
          return { body: '["version"]\n["String"]\n["24.8.1"]\n' };
        }
        return {
          body:
            '["id","name"]\n["UInt64","Nullable(String)"]\n["1","alpha"]\n["2",null]\n',
        };
      },
      async (dsn) => {
        const target: DatabaseEngineTarget = {
          driver: "clickhouse",
          dsn,
          schema: "",
          allowedTables: ["events"],
        };
        const tables = await describeDatabaseTables(target, { search: "ev" });
        expect(tables.items).toEqual([{ name: "events" }]);
        const columns = await describeDatabaseColumns(target, "events");
        expect(columns).toEqual([
          { name: "id", dataType: "UInt64", nullable: false, primaryKey: true },
          { name: "name", dataType: "Nullable(String)", nullable: true, primaryKey: false },
          { name: "amount", dataType: "Decimal(10,2)", nullable: false, primaryKey: false },
        ]);
        const rows = await readDatabaseTableRows(target, "events", 0, 10);
        expect(rows).toEqual({
          columns: ["id", "name"],
          rows: [
            ["1", "alpha"],
            ["2", null],
          ],
        });
        await expect(
          describeDatabaseColumns(target, "other"),
        ).rejects.toMatchObject({ code: "table_not_allowed" });
        await expect(
          describeDatabaseTables({ ...target, schema: "" }, { offset: -1 }),
        ).rejects.toMatchObject({ code: "invalid_argument", message: "invalid_offset" });
        await expect(
          readDatabaseTableRows(target, "events", 0, 201),
        ).rejects.toMatchObject({ code: "invalid_argument", message: "limit_must_be_1_to_200" });
        const tested = await testDatabaseEngine(target);
        expect(tested.version).toBe("24.8.1");
        expect(tested.tableCount).toBe(1);
      },
    );
  });

  it("maps connection failures to a stable error without leaking secrets", async () => {
    const target: DatabaseEngineTarget = {
      driver: "clickhouse",
      dsn: "clickhouse://tester:top-secret@127.0.0.1:1/analytics",
      schema: "",
      allowedTables: [],
    };
    await expect(
      runDatabaseQuery(target, { sql: "select 1" }),
    ).rejects.toSatisfy((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      return message === "connection_failed" && !message.includes("top-secret");
    });
    await closeDatabaseConnectionPools();
  });
});

const clickhouseDsn = process.env.COREKG_TEST_CLICKHOUSE_DSN;

describe.skipIf(!clickhouseDsn)("clickhouse database engine (real server)", () => {
  const table = `engine_ch_${Date.now().toString(36)}`;
  const target: DatabaseEngineTarget = {
    driver: "clickhouse",
    dsn: clickhouseDsn as string,
    schema: "",
    allowedTables: [table],
  };

  afterAll(async () => {
    await runDatabaseExecute(
      { ...target, allowedTables: [] },
      { sql: `drop table if exists ${table}` },
    ).catch(() => undefined);
    await closeDatabaseConnectionPools();
  });

  it("executes, queries with bound params, browses and tests", async () => {
    await runDatabaseExecute(
      { ...target, allowedTables: [] },
      {
        sql: `create table ${table} (id UInt64, name Nullable(String), amount Decimal(10,2)) engine = Memory`,
      },
    );
    await runDatabaseExecute(
      { ...target, allowedTables: [] },
      {
        sql: `insert into ${table} (id, name, amount) values (?, ?, ?)`,
        params: [1, "alpha", 12.3],
      },
    );
    const result = await runDatabaseQuery(target, {
      sql: `select id, name, amount from ${table} where id > ? order by id`,
      params: [0],
    });
    expect(result.columns).toEqual(["id", "name", "amount"]);
    expect(result.rows).toEqual([["1", "alpha", "12.30"]]);
    const tables = await describeDatabaseTables(target, {});
    expect(tables.items).toEqual([{ name: table }]);
    const columns = await describeDatabaseColumns(target, table);
    expect(columns.map((column) => column.name)).toEqual(["id", "name", "amount"]);
    const rows = await readDatabaseTableRows(target, table, 0, 10);
    expect(rows.rows).toEqual([["1", "alpha", "12.30"]]);
    const tested = await testDatabaseEngine(target);
    expect(tested.version).not.toBe("");
    expect(tested.tableCount).toBe(1);
  });
});
