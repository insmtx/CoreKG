import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError, createDb, createId, destroyDb, runMigrations, type Db } from "@corekg/framework";
import type { DatabaseConnection } from "../src/domain/connection.js";
import type { DatabaseConnector } from "../src/application/connection-ports.js";
import { DatabaseHistoryService } from "../src/application/database-history-service.js";
import type {
  DatabaseHistoryRepository,
  DatabaseRecordInput,
  DatabaseRecordRow,
  DatabaseRecordSummary,
  DatabaseSavedQuery,
} from "../src/application/database-history-ports.js";
import type { Trx } from "../src/application/ports.js";
import { PostgresDatabaseHistoryRepository } from "../src/infrastructure/postgres-database-history.repository.js";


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
const connection: DatabaseConnection = {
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
  lastTestOk: true,
  lastTestedAt: null,
  createdBy: 1,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
};

interface FakeRecord extends DatabaseRecordRow {
  createdOrder: number;
}

interface FakeSaved extends DatabaseSavedQuery {
  order: number;
}

function fakeHistoryRepository(): DatabaseHistoryRepository & {
  records: FakeRecord[];
  saved: FakeSaved[];
  transactions: number;
} {
  const records: FakeRecord[] = [];
  const saved: FakeSaved[] = [];
  let nextId = 1;
  let nextSavedId = 1;
  let order = 1;
  const now = new Date("2026-01-03T00:00:00.000Z");

  const summaryOf = (row: FakeRecord): DatabaseRecordSummary => ({
    id: row.id,
    publicId: row.publicId,
    orgId: row.orgId,
    namespaceId: row.namespaceId,
    connectionId: row.connectionId,
    principalKind: row.principalKind,
    principalId: row.principalId,
    action: row.action,
    sql: row.sql,
    sqlComplete: row.sqlComplete,
    parameterized: row.parameterized,
    sqlSha256: row.sqlSha256,
    success: row.success,
    errorCode: row.errorCode,
    rowCount: row.rowCount,
    affectedRows: row.affectedRows,
    elapsedMs: row.elapsedMs,
    truncated: row.truncated,
    targetHash: row.targetHash,
    hasResult: row.result !== null,
    createdAt: row.createdAt,
  });

  const activeSorted = (connectionId: number): FakeRecord[] =>
    records
      .filter((row) => row.connectionId === connectionId && row.status === "active")
      .sort((a, b) => b.createdOrder - a.createdOrder);

  return {
    records,
    saved,
    transactions: 0,
    async insertRecord(_trx: Trx, input) {
      const row: FakeRecord = {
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
        hasResult: (input.result ?? null) !== null,
        createdAt: now,
        result: input.result ?? null,
        requestPublicId: input.requestPublicId ?? null,
        status: "active",
        createdOrder: order++,
      };
      records.push(row);
      return summaryOf(row);
    },
    async trimRecords(_trx, connectionId, keep) {
      for (const row of activeSorted(connectionId).slice(keep)) {
        row.status = "archived";
        row.result = null;
        row.hasResult = false;
      }
    },
    async trimSnapshots(_trx, connectionId, keep) {
      const withResult = activeSorted(connectionId).filter((row) => row.result !== null);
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
        .sort((a, b) => b.createdOrder - a.createdOrder)
        .slice(0, limit)
        .map(summaryOf);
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
      const row: FakeSaved = {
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
        order: order++,
      };
      saved.push(row);
      return row;
    },
    async listSavedQueries(orgId, namespaceId, connectionId) {
      return saved
        .filter(
          (row) =>
            row.orgId === orgId &&
            row.namespaceId === namespaceId &&
            row.connectionId === connectionId &&
            row.status === "active",
        )
        .sort((a, b) => b.order - a.order);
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

function harness() {
  const repository = fakeHistoryRepository();
  const transactionState = { count: 0 };
  const db = {
    transaction: () => ({
      execute: async <T>(fn: (trx: Trx) => Promise<T>): Promise<T> => {
        transactionState.count += 1;
        return fn(fakeTrx as unknown as Trx);
      },
    }),
  } as unknown as Db;
  let currentConnection = connection;
  const lookup = {
    async getByPublicId(orgId: number, namespaceId: number, publicId: string) {
      if (
        orgId !== currentConnection.orgId ||
        namespaceId !== currentConnection.namespaceId ||
        publicId !== currentConnection.publicId
      ) {
        throw new AppError("database_connection_not_found", 404, "database_connection_not_found");
      }
      return currentConnection;
    },
    async getById(orgId: number, namespaceId: number, id: number) {
      if (
        orgId !== currentConnection.orgId ||
        namespaceId !== currentConnection.namespaceId ||
        id !== currentConnection.id
      ) {
        throw new AppError("database_connection_not_found", 404, "database_connection_not_found");
      }
      return currentConnection;
    },
  };
  let fingerprint = "hash-current";
  const connector: DatabaseConnector = {
    async targetFingerprint() {
      return fingerprint;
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
      return { columns: [], rows: [], truncated: false, rowCount: 0, elapsedMs: 1 };
    },
    async execute() {
      return { columns: [], rows: [], truncated: false, rowCount: 0, elapsedMs: 1, affected: 0 };
    },
  };
  const service = new DatabaseHistoryService({
    db,
    repository,
    connections: lookup,
    connector,
  });
  return {
    service,
    repository,
    transactionState,
    setFingerprint(value: string) {
      fingerprint = value;
    },
    setConnection(value: DatabaseConnection) {
      currentConnection = value;
    },
  };
}

function recordInput(overrides: Partial<DatabaseRecordInput> = {}): DatabaseRecordInput {
  return {
    orgId: 1,
    namespaceId: 2,
    connectionId: 5,
    principalKind: "api_key",
    principalId: 11,
    action: "query",
    sql: "select 1",
    parameterized: false,
    success: true,
    errorCode: null,
    rowCount: 1,
    affectedRows: null,
    elapsedMs: 3,
    truncated: false,
    targetHash: "hash-current",
    ...overrides,
  };
}

describe("database history service", () => {
  it("truncates sql, hashes the original, and trims records and snapshots", async () => {
    const h = harness();
    const longSql = `select '${"x".repeat(3000)}'`;
    const longId = await h.service.record(recordInput({ sql: longSql, result: null }));
    const longRow = h.repository.records.find((row) => row.publicId === longId)!;
    expect(longRow.sql).toHaveLength(2048);
    expect(longRow.sqlComplete).toBe(false);
    expect(longRow.sqlSha256).toBe(createHash("sha256").update(longSql).digest("hex"));

    const shortId = await h.service.record(recordInput({ sql: "select 2", parameterized: true }));
    const shortRow = h.repository.records.find((row) => row.publicId === shortId)!;
    expect(shortRow.sql).toBe("select 2");
    expect(shortRow.sqlComplete).toBe(true);
    expect(shortRow.parameterized).toBe(true);

    const snapshotIds: string[] = [];
    for (let index = 0; index < 13; index += 1) {
      snapshotIds.push(
        await h.service.record(
          recordInput({
            sql: `select ${index}`,
            result: { columns: ["v"], rows: [[String(index)]], truncated: false },
          }),
        ),
      );
    }
    expect(h.repository.records.filter((row) => row.result !== null)).toHaveLength(12);
    expect(h.repository.records.find((row) => row.publicId === snapshotIds[0])?.result).toBeNull();
    expect(h.repository.records.find((row) => row.publicId === snapshotIds[1])?.result).not.toBeNull();

    for (let index = 0; index < 105; index += 1) {
      await h.service.record(recordInput({ sql: `select history_${index}` }));
    }
    const active = h.repository.records.filter((row) => row.status === "active");
    expect(active).toHaveLength(100);
    const listed = await h.service.list(1, 2, "conn1", 100);
    expect(listed).toHaveLength(100);
    expect(listed[0]?.connectionPublicId).toBe("conn1");
    expect(listed[0]?.sql).toBe("select history_104");
  });

  it("lists only records matching the current target hash", async () => {
    const h = harness();
    await h.service.record(recordInput({ sql: "select old" }));
    h.setFingerprint("hash-new");
    expect(await h.service.list(1, 2, "conn1")).toEqual([]);
    await h.service.record(
      recordInput({ sql: "select new", targetHash: "hash-new", result: null }),
    );
    const items = await h.service.list(1, 2, "conn1");
    expect(items).toHaveLength(1);
    expect(items[0]?.sql).toBe("select new");
  });

  it("reads snapshots only for active connections and the current target", async () => {
    const h = harness();
    const recordId = await h.service.record(
      recordInput({ result: { columns: ["v"], rows: [["1"]], truncated: false } }),
    );
    const loaded = await h.service.readSnapshot(1, 2, recordId);
    expect(loaded.connectionPublicId).toBe("conn1");
    expect(loaded.record.result).toEqual({ columns: ["v"], rows: [["1"]], truncated: false });

    await expect(h.service.readSnapshot(1, 3, recordId)).rejects.toMatchObject({
      status: 404,
      message: "database_record_not_found",
    });
    h.setFingerprint("hash-moved");
    await expect(h.service.readSnapshot(1, 2, recordId)).rejects.toMatchObject({
      status: 404,
      message: "database_record_not_found",
    });
    h.setFingerprint("hash-current");
    h.setConnection({ ...connection, status: "disabled" });
    await expect(h.service.readSnapshot(1, 2, recordId)).rejects.toMatchObject({
      status: 404,
      message: "database_record_not_found",
    });
    h.setConnection({ ...connection, status: "active" });
    const noResultId = await h.service.record(recordInput({ result: null }));
    await expect(h.service.readSnapshot(1, 2, noResultId)).rejects.toMatchObject({
      status: 404,
      message: "database_record_not_found",
    });
  });

  it("keeps one active saved query per sql hash and archives it on removal", async () => {
    const h = harness();
    const sqlText = "select id from orders";
    const first = await h.service.saveQuery(1, 2, "conn1", 7, sqlText);
    const duplicate = await h.service.saveQuery(1, 2, "conn1", 7, sqlText);
    expect(duplicate.publicId).toBe(first.publicId);
    expect(await h.service.listSaved(1, 2, "conn1")).toHaveLength(1);

    const second = await h.service.saveQuery(1, 2, "conn1", 7, "select count(*) from orders");
    expect(second.publicId).not.toBe(first.publicId);
    expect(await h.service.listSaved(1, 2, "conn1")).toHaveLength(2);

    await h.service.removeSaved(1, 2, "conn1", first.publicId);
    const remaining = await h.service.listSaved(1, 2, "conn1");
    expect(remaining.map((row) => row.publicId)).toEqual([second.publicId]);
    const recreated = await h.service.saveQuery(1, 2, "conn1", 7, sqlText);
    expect(recreated.publicId).not.toBe(first.publicId);

    await expect(h.service.saveQuery(1, 2, "conn1", 7, "   ")).rejects.toMatchObject({
      status: 400,
    });
    await expect(h.service.saveQuery(1, 3, "conn1", 7, sqlText)).rejects.toMatchObject({
      status: 404,
      message: "database_connection_not_found",
    });
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `dbhistory_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("postgres database history repository", () => {
  let db: Db;
  let repository: PostgresDatabaseHistoryRepository;
  let orgId: number;
  let namespaceId: number;
  let connectionId: number;

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]?.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${createId()}, ${orgId}, 'Alpha') returning id
    `.execute(db);
    namespaceId = Number(ns.rows[0]?.id);
    const conn = await sql<{ id: string }>`
      insert into database_connections
        (public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name, allowed_tables, created_by)
      values (${createId()}, ${orgId}, ${namespaceId}, 'orders', 'postgres', 'SOURCE_ORDERS', 'public', '[]'::jsonb, 1)
      returning id
    `.execute(db);
    connectionId = Number(conn.rows[0]?.id);
    repository = new PostgresDatabaseHistoryRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  it("inserts, queries, trims and archives records and saved queries", async () => {
    const trx = db as unknown as Trx;
    const repoInput = {
      orgId,
      namespaceId,
      connectionId,
      targetHash: "hash-current",
    };
    const first = await repository.insertRecord(trx, {
      ...recordInput(repoInput),
      publicId: createId(),
      sql: "select 1",
      sqlComplete: true,
      sqlSha256: createHash("sha256").update("select 1").digest("hex"),
      result: { columns: ["v"], rows: [["1"]], truncated: false },
    });
    await repository.insertRecord(trx, {
      ...recordInput(repoInput),
      publicId: createId(),
      sql: "select 2",
      sqlComplete: true,
      sqlSha256: createHash("sha256").update("select 2").digest("hex"),
      result: { columns: ["v"], rows: [["2"]], truncated: false },
    });
    await repository.trimSnapshots(trx, connectionId, 1);
    const listed = await repository.listRecords(orgId, namespaceId, connectionId, "hash-current", 10);
    expect(listed).toHaveLength(2);
    expect(listed.filter((row) => row.hasResult)).toHaveLength(1);
    expect(listed.find((row) => row.publicId === first.publicId)?.hasResult).toBe(false);
    expect(
      await repository.listRecords(orgId, namespaceId, connectionId, "hash-other", 10),
    ).toEqual([]);

    const loaded = await repository.findRecordByPublicId(orgId, namespaceId, listed[0]!.publicId);
    expect(loaded?.result).not.toBeNull();
    expect(await repository.findRecordByPublicId(orgId, namespaceId + 1, first.publicId)).toBeUndefined();

    await repository.trimRecords(trx, connectionId, 1);
    expect(
      await repository.listRecords(orgId, namespaceId, connectionId, "hash-current", 10),
    ).toHaveLength(1);

    const sqlText = "select id from orders";
    const saved = await repository.insertSavedQuery(trx, {
      publicId: createId(),
      orgId,
      namespaceId,
      connectionId,
      actorId: 1,
      sql: sqlText,
      sqlSha256: createHash("sha256").update(sqlText).digest("hex"),
    });
    const duplicate = await repository.insertSavedQuery(trx, {
      publicId: createId(),
      orgId,
      namespaceId,
      connectionId,
      actorId: 1,
      sql: sqlText,
      sqlSha256: createHash("sha256").update(sqlText).digest("hex"),
    });
    expect(duplicate.publicId).toBe(saved.publicId);
    expect(await repository.listSavedQueries(orgId, namespaceId, connectionId)).toHaveLength(1);
    await repository.archiveSavedQuery(orgId, namespaceId, connectionId, saved.publicId);
    expect(await repository.listSavedQueries(orgId, namespaceId, connectionId)).toEqual([]);
  });
});
