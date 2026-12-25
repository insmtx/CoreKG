import { describe, expect, it } from "vitest";
import { PostgresQueryCompiler, createQueryId } from "kysely";
import type { Db, OutboxWriter } from "@corekg/framework";
import { DatabaseConnectionService } from "../src/application/connection-service.js";
import type {
  DatabaseConnectionRepository,
  DatabaseConnector,
} from "../src/application/connection-ports.js";
import { DatabaseExecutionService } from "../src/application/database-execution-service.js";
import type { DatabaseHistoryService } from "../src/application/database-history-service.js";
import type { Trx } from "../src/application/ports.js";
import type { DatabaseConnection } from "../src/domain/connection.js";

interface Compiled {
  sql: string;
  parameters: readonly unknown[];
}

function harness() {
  const queries: Compiled[] = [];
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
    compileQuery(node: Parameters<PostgresQueryCompiler["compileQuery"]>[0]) {
      return new PostgresQueryCompiler().compileQuery(node, createQueryId());
    },
    executeQuery: async (compiled: Compiled) => {
      queries.push(compiled);
      return { rows: [], numAffectedRows: 0n };
    },
  };
  const db = {
    transaction: () => ({
      execute: async <T>(fn: (trx: Trx) => Promise<T>): Promise<T> =>
        fn(fakeTrx as unknown as Trx),
    }),
  } as unknown as Db;
  const outbox: OutboxWriter = { append: async () => {} };
  return { db, queries, outbox };
}

const connection: DatabaseConnection = {
  id: 5,
  publicId: "conn1",
  orgId: 7,
  namespaceId: 3,
  name: "orders",
  driver: "postgres",
  dsnRef: "SOURCE_ORDERS",
  schemaName: "public",
  allowedTables: [],
  status: "active",
  lastTestOk: true,
  lastTestedAt: null,
  createdBy: 1,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
};

const connector: DatabaseConnector = {
  async targetFingerprint() {
    return "fingerprint";
  },
  async testConnection() {
    return { version: "", tableCount: 0, tablesTruncated: false, elapsedMs: 1 };
  },
  async suggestName() {
    return "orders";
  },
  async listSchemaTables() {
    return { items: [], truncated: false, offset: 0 };
  },
  async describeTable() {
    return [];
  },
  async readRows() {
    return { columns: [], rows: [] };
  },
  async queryReadonly() {
    return {
      columns: ["id"],
      rows: [["1"]],
      truncated: true,
      rowCount: 1,
      elapsedMs: 4,
    };
  },
};

function auditQuery(queries: Compiled[]): Compiled {
  const found = queries.find((query) => query.sql.includes("insert into audit_logs"));
  expect(found).toBeDefined();
  return found as Compiled;
}

function auditAfter(parameters: readonly unknown[]): Record<string, unknown> {
  const after = parameters.find(
    (value): value is string => typeof value === "string" && value.includes("sql_sha256"),
  );
  expect(after).toBeDefined();
  return JSON.parse(after as string) as Record<string, unknown>;
}

function assertNoSqlOrDsn(parameters: readonly unknown[]): void {
  const serialized = JSON.stringify(parameters);
  expect(serialized).not.toContain("select * from orders");
  expect(serialized).not.toContain("secret@example.com");
  expect(serialized).not.toContain("SOURCE_ORDERS");
}

describe("source read-only query audit", () => {
  it("records a metadata-only audit row for database execution queries", async () => {
    const { db, queries, outbox } = harness();
    const execution = new DatabaseExecutionService({
      db,
      connections: {
        resolveAuthorizedByPublicId: async () => connection,
        listSchemaTables: async () => ({ items: [], truncated: false, offset: 0 }),
        describeTable: async () => [],
        readRows: async () => ({ columns: [], rows: [] }),
      },
      connector,
      history: {
        record: async () => "record-1",
      } as unknown as DatabaseHistoryService,
      outbox,
    });

    const result = await execution.query(
      { orgId: 7, namespaceId: 3, principalKind: "user", principalId: 2, actorId: 2 },
      "conn1",
      "select * from orders where email = $1",
      ["secret@example.com"],
    );

    expect(result.rowCount).toBe(1);
    const audit = auditQuery(queries);
    expect(audit.parameters).toContain("db.query.executed");
    expect(audit.parameters).toContain("database_connection");
    const after = auditAfter(audit.parameters);
    expect(after.sql_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(after.row_count).toBe(1);
    expect(after.truncated).toBe(true);
    assertNoSqlOrDsn(audit.parameters);
  });

  it("records the fallback connection query path without SQL or DSN", async () => {
    const { db, queries, outbox } = harness();
    const repository = {
      findByPublicId: async (orgId: number, namespaceId: number, publicId: string) =>
        orgId === 7 && namespaceId === 3 && publicId === "conn1" ? connection : undefined,
      findAuthorizedByPublicId: async (orgId: number, namespaceId: number, publicId: string) =>
        orgId === 7 && namespaceId === 3 && publicId === "conn1" ? connection : undefined,
    } as unknown as DatabaseConnectionRepository;
    const service = new DatabaseConnectionService({ db, repository, connector, outbox });

    const result = await service.queryReadonly({
      orgId: 7,
      namespaceId: 3,
      actorId: 2,
      publicId: "conn1",
      sql: "select * from orders where email = $1",
      params: ["secret@example.com"],
    });

    expect(result.rowCount).toBe(1);
    const audit = auditQuery(queries);
    expect(audit.parameters).toContain("db.query.executed");
    expect(audit.parameters).toContain("database_connection");
    const after = auditAfter(audit.parameters);
    expect(after.sql_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(after.truncated).toBe(true);
    assertNoSqlOrDsn(audit.parameters);
  });
});
