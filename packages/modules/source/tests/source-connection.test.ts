import { describe, expect, it } from "vitest";
import { AppError, type Db, type OutboxWriter } from "@corekg/framework";
import { SourceService, effectiveSourceConfig } from "../src/application/source-service.js";
import { SyncService } from "../src/application/sync-service.js";
import type {
  DatabaseConnectionResolver,
  ResolvedDatabaseConnection,
} from "../src/application/connection-ports.js";
import type {
  DocumentIngestPort,
  SourceConnector,
  SourceRepository,
  SyncJobQueue,
} from "../src/application/ports.js";
import type { Source, SyncRecord } from "../src/domain/source.js";

// Everything in this file runs without a database: services are built with fakes.

const resolved: ResolvedDatabaseConnection = {
  dsnRef: "SOURCE_LIVE",
  schema: "public",
  tables: [{ name: "orders", primaryKey: "id", columns: ["id", "amount"] }],
};

const resolver: DatabaseConnectionResolver = {
  async resolveForSource(input) {
    return input.orgId === 10 && input.namespaceId === 100 && input.publicId === "conn1"
      ? resolved
      : undefined;
  },
};

const databaseConnector: SourceConnector = {
  type: "database",
  validateConfig(config) {
    const value = (typeof config === "object" && config !== null ? config : {}) as Record<
      string,
      unknown
    >;
    const tables = value.tables;
    if (typeof value.dsn_ref !== "string" || typeof value.schema !== "string") {
      throw new AppError("invalid_config", 400, "database_shape_required");
    }
    if (!Array.isArray(tables) || tables.length === 0) {
      throw new AppError("invalid_config", 400, "tables_required");
    }
  },
  async list() {
    return { items: [], nextCursor: null, exhausted: true };
  },
  async fetch() {
    return { bytes: Buffer.from("", "utf8"), mime: "application/json" };
  },
};

const baseSource = (over: Partial<Source> = {}): Source => ({
  id: 1,
  publicId: "src_db",
  orgId: 10,
  namespaceId: 100,
  sourceType: "database",
  name: "Orders",
  config: {},
  syncMode: "manual",
  scheduleCron: "",
  syncStatus: "idle",
  lastSyncAt: null,
  status: "active",
  createdAt: new Date(),
  ...over,
});

const fakeDb = {
  transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
} as unknown as Db;

const noDocuments: DocumentIngestPort = {
  async create() {
    throw new Error("not used");
  },
  async addVersion() {
    throw new Error("not used");
  },
  async delete() {},
};

const fakeOutbox = {
  async append() {},
} as unknown as OutboxWriter;

function sourceService(connections?: DatabaseConnectionResolver) {
  const stored: unknown[] = [];
  let seed = baseSource();
  const repo: SourceRepository = {
    async create(input) {
      stored.push(input.config);
      seed = baseSource({
        id: 2,
        publicId: input.publicId,
        sourceType: input.sourceType,
        name: input.name,
        config: input.config,
        syncMode: input.syncMode,
        scheduleCron: input.scheduleCron,
      });
      return seed;
    },
    async findById(id) {
      return id === seed.id ? seed : undefined;
    },
    async findByPublicId(orgId, publicId) {
      return publicId === seed.publicId && orgId === seed.orgId ? seed : undefined;
    },
    async list() {
      return [seed];
    },
    async update(_id, input) {
      if (input.config !== undefined) {
        stored.push(input.config);
        seed = { ...seed, config: input.config };
      }
      return seed;
    },
    async softDelete() {},
    async setSyncState() {},
    async createSyncRecord(input) {
      return {
        id: 500,
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        sourceId: input.sourceId,
        jobId: 0,
        mode: input.mode,
        startedAt: new Date(),
        finishedAt: null,
        result: "running",
        createdCount: 0,
        updatedCount: 0,
        deletedCount: 0,
        failedCount: 0,
        error: "",
        cursorBefore: input.cursorBefore,
        cursorAfter: null,
      } satisfies SyncRecord;
    },
    async findSyncRecord() {
      return undefined;
    },
    async attachJob() {},
    async finishSyncRecord() {},
    async getCursor() {
      return {};
    },
    async setCursor() {},
    async findVersionByHash() {
      return undefined;
    },
    async latestVersion() {
      return undefined;
    },
    async insertVersion(input) {
      return { ...input, documentPublicId: null } as never;
    },
    async listTrackedDocuments() {
      return [];
    },
  };
  const jobs: SyncJobQueue = {
    async submit() {
      return { created: true, job: { id: 1 } };
    },
  };
  const service = new SourceService({
    db: fakeDb,
    repository: repo,
    connectors: new Map([["database", databaseConnector]]),
    jobs,
    ...(connections === undefined ? {} : { connections }),
  });
  return { service, stored };
}

const createDbSource = (service: SourceService, config: unknown) =>
  service.create({
    orgId: 10,
    userId: 1,
    namespaceId: 100,
    values: { sourceType: "database", name: "Orders", config },
  });

describe("source effective config", () => {
  it("creates a connection-backed source but stores only the raw config", async () => {
    const { service, stored } = sourceService(resolver);
    const created = await createDbSource(service, { connection_id: "conn1", batch_size: 50 });
    expect(created.sourceType).toBe("database");
    expect(stored.at(-1)).toEqual({ connection_id: "conn1", batch_size: 50 });
  });

  it("rejects unknown or cross-namespace connection ids", async () => {
    const { service } = sourceService(resolver);
    await expect(createDbSource(service, { connection_id: "ghost" })).rejects.toMatchObject({
      status: 400,
      code: "db_connection_unavailable",
      message: "db_connection_unavailable",
    });
    await expect(createDbSource(service, { connection_id: "conn1" })).resolves.toBeTruthy();
    const otherNs = service;
    await expect(
      otherNs.create({
        orgId: 11,
        userId: 1,
        namespaceId: 100,
        values: { sourceType: "database", name: "Other", config: { connection_id: "conn1" } },
      }),
    ).rejects.toMatchObject({ code: "db_connection_unavailable" });
  });

  it("rejects connections with an empty table whitelist as tables_required", async () => {
    const emptyResolver: DatabaseConnectionResolver = {
      async resolveForSource() {
        return { ...resolved, tables: [] };
      },
    };
    const { service } = sourceService(emptyResolver);
    await expect(createDbSource(service, { connection_id: "conn1" })).rejects.toMatchObject({
      status: 400,
      message: "tables_required",
    });
  });

  it("rejects connection ids when no resolver is wired", async () => {
    const { service } = sourceService(undefined);
    await expect(createDbSource(service, { connection_id: "conn1" })).rejects.toMatchObject({
      status: 400,
      code: "db_connection_unavailable",
    });
  });

  it("keeps legacy inline configs working", async () => {
    const { service, stored } = sourceService(resolver);
    const inline = {
      dsn_ref: "SOURCE_OLD",
      schema: "public",
      tables: [{ name: "orders", primary_key: "id", columns: ["id"] }],
    };
    const created = await createDbSource(service, inline);
    expect(created.sourceType).toBe("database");
    expect(stored.at(-1)).toEqual(inline);
  });

  it("validates the effective config when syncing", async () => {
    const { service } = sourceService(resolver);
    const created = await createDbSource(service, { connection_id: "conn1" });
    const { record } = await service.sync(10, created.publicId);
    expect(record.result).toBe("running");
  });
});

describe("sync config resolver", () => {
  const record: SyncRecord = {
    id: 500,
    publicId: "sync_1",
    orgId: 10,
    namespaceId: 100,
    sourceId: 1,
    jobId: 0,
    mode: "manual",
    startedAt: new Date(),
    finishedAt: null,
    result: "running",
    createdCount: 0,
    updatedCount: 0,
    deletedCount: 0,
    failedCount: 0,
    error: "",
    cursorBefore: {},
    cursorAfter: null,
  };

  function syncService(
    source: Source,
    list: (input: { config: unknown }) => Promise<{
      items: never[];
      nextCursor: null;
      exhausted: true;
    }>,
    configResolver?: (source: Source) => Promise<unknown>,
    finished: SyncRecord[] = [],
  ) {
    const repository = {
      async findSyncRecord(id: number) {
        return id === record.id ? record : undefined;
      },
      async findById(id: number) {
        return id === source.id ? source : undefined;
      },
      async finishSyncRecord(
        _trx: unknown,
        _id: number,
        input: Parameters<SourceRepository["finishSyncRecord"]>[2],
      ) {
        finished.push({ ...record, ...input });
      },
      async setSyncState() {},
      async listTrackedDocuments() {
        return [];
      },
      async setCursor() {},
    } as unknown as SourceRepository;
    const connector: SourceConnector = { ...databaseConnector, list };
    return new SyncService({
      db: fakeDb,
      repository,
      connectors: new Map([["database", connector]]),
      documents: noDocuments,
      outbox: fakeOutbox,
      ...(configResolver === undefined ? {} : { configResolver }),
    });
  }

  it("passes the resolved config to connector.list", async () => {
    const source = baseSource({ config: { connection_id: "conn1", batch_size: 50 } });
    let seen: unknown;
    const sync = syncService(
      source,
      async (input) => {
        seen = input.config;
        return { items: [], nextCursor: null, exhausted: true };
      },
      (item) => effectiveSourceConfig(item, resolver),
    );
    await sync.run(record.id);
    expect(seen).toEqual({
      dsn_ref: "SOURCE_LIVE",
      schema: "public",
      tables: [{ name: "orders", primary_key: "id", columns: ["id", "amount"] }],
      batch_size: 50,
    });
  });

  it("preserves table sync options for connection-backed sources", async () => {
    const source = baseSource({
      config: { connection_id: "conn1", batch_size: 20, sync_mode: "table" },
    });
    let seen: unknown;
    const sync = syncService(
      source,
      async (input) => {
        seen = input.config;
        return { items: [], nextCursor: null, exhausted: true };
      },
      (item) => effectiveSourceConfig(item, resolver),
    );
    await sync.run(record.id);
    expect(seen).toEqual({
      dsn_ref: "SOURCE_LIVE",
      schema: "public",
      tables: [{ name: "orders", primary_key: "id", columns: ["id", "amount"] }],
      batch_size: 20,
      sync_mode: "table",
    });
  });

  it("fails the record when the connection is unavailable", async () => {
    const source = baseSource({ config: { connection_id: "ghost" } });
    const finished: SyncRecord[] = [];
    const brokenResolver: DatabaseConnectionResolver = {
      async resolveForSource() {
        return undefined;
      },
    };
    let listCalls = 0;
    const sync = syncService(
      source,
      async () => {
        listCalls += 1;
        return { items: [], nextCursor: null, exhausted: true };
      },
      (item) => effectiveSourceConfig(item, brokenResolver),
      finished,
    );
    await sync.run(record.id);
    expect(listCalls).toBe(0);
    expect(finished.at(-1)).toMatchObject({ result: "failed", error: "db_connection_unavailable" });
  });

  it("uses the stored config when no resolver is provided", async () => {
    const inline = {
      dsn_ref: "SOURCE_INLINE",
      schema: "public",
      tables: [{ name: "orders", primary_key: "id", columns: ["id"] }],
    };
    const source = baseSource({ config: inline });
    let seen: unknown;
    const sync = syncService(source, async (input) => {
      seen = input.config;
      return { items: [], nextCursor: null, exhausted: true };
    });
    await sync.run(record.id);
    expect(seen).toEqual(inline);
  });
});
